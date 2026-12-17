use anyhow::{bail, ensure, Context, Result};
use clap::{ArgMatches, Command};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::env;
use std::fs::{self, File, OpenOptions, TryLockError};
use std::io::Write;
use std::net::TcpListener;
use std::os::unix::fs::{MetadataExt, OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::process::{self, Stdio};
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::net::{UnixListener, UnixStream};
use tokio::process::Child;
use tokio::signal::unix::{signal, SignalKind};
use tokio::time::{sleep, timeout, Instant};

const DISCOVERY: &str = "agent-service.json";
const OWNER: &str = "agent-service.supervisor.lock";
const CALLER: &str = "agent-service.lock";
const CONTROL: &str = "agent-service.stop.sock";
const POLL: Duration = Duration::from_millis(100);

pub fn commands(cmd: Command) -> Command {
    cmd.subcommand(Command::new("start").about("Start or reuse the shared Skink agent"))
        .subcommand(Command::new("status").about("Check the shared Skink agent"))
        .subcommand(Command::new("stop").about("Stop the shared Skink agent"))
        .subcommand(Command::new("supervise").hide(true))
}

fn nonempty(name: &str) -> Option<PathBuf> {
    env::var_os(name)
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
}

pub fn dispatch(args: &ArgMatches) -> Option<Result<()>> {
    let action = args.subcommand_name().unwrap_or_default();
    let lifecycle = matches!(action, "start" | "stop" | "status" | "supervise");
    let data = match prepare(lifecycle) {
        Ok(data) => data,
        Err(err) => return Some(Err(err)),
    };
    if !lifecycle {
        if action == "serve" && env::var_os("SKINK_SUPERVISED").is_some() {
            env::remove_var("SKINK_SUPERVISED");
            // The supervisor alone holds the writer. Do not leave an orphan
            // scheduler behind if the supervisor is killed without cleanup.
            std::thread::spawn(|| {
                let _ = std::io::copy(&mut std::io::stdin(), &mut std::io::sink());
                process::exit(1);
            });
        }
        return None;
    }
    Some(
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .map_err(anyhow::Error::from)
            .and_then(|runtime| runtime.block_on(handle(action, &data))),
    )
}

fn prepare(lifecycle: bool) -> Result<PathBuf> {
    let home = env::home_dir()
        .context("missing home directory")?
        .join("Library/Application Support/Skink");
    let data = std::path::absolute(
        nonempty("SKINK_AGENT_SERVICE_GOOSE_PATH_ROOT")
            .or_else(|| nonempty("GOOSE_PATH_ROOT"))
            .unwrap_or_else(|| home.join("goose")),
    )?;
    env::set_var("GOOSE_PATH_ROOT", &data);
    if nonempty("GOOSE_KEYRING_SERVICE").is_none() {
        env::set_var("GOOSE_KEYRING_SERVICE", "Skink");
    }
    if !lifecycle {
        return Ok(data);
    }
    let dir = std::path::absolute(nonempty("SKINK_AGENT_SERVICE_DIR").unwrap_or(home))?;
    fs::create_dir_all(&dir)?;
    env::set_var("SKINK_AGENT_SERVICE_DIR", &dir);
    // Relative socket names also work under macOS's short sun_path limit in deep profiles.
    env::set_current_dir(&dir)?;
    Ok(data)
}

fn try_lock(path: &str) -> Result<Option<File>> {
    let file = OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .mode(0o600)
        .open(path)?;
    match file.try_lock() {
        Ok(()) => Ok(Some(file)),
        Err(TryLockError::WouldBlock) => Ok(None),
        Err(TryLockError::Error(err)) => Err(err.into()),
    }
}

async fn handle(action: &str, data: &Path) -> Result<()> {
    if action == "supervise" {
        // No controlling terminal or inherited client streams.
        if unsafe { libc::setsid() } == -1 {
            return Err(std::io::Error::last_os_error().into());
        }
        let Some(_owner) = try_lock(OWNER)? else {
            return Ok(());
        };
        fs::create_dir_all(data)?;
        remove(CONTROL)?;
        remove(DISCOVERY)?;
        let listener = UnixListener::bind(CONTROL)?;
        fs::set_permissions(CONTROL, fs::Permissions::from_mode(0o600))?;
        let result = supervise(data, listener).await;
        remove(DISCOVERY)?;
        remove(CONTROL)?;
        return result;
    }
    if action == "status" {
        ensure!(
            try_lock(OWNER)?.is_none() && healthy().await,
            "Skink is not ready"
        );
    } else {
        timeout(Duration::from_secs(35), change(action, data))
            .await
            .context("timed out waiting for Skink")??;
    }
    println!(
        "Skink is {}",
        if action == "stop" {
            "stopped"
        } else {
            "running"
        }
    );
    Ok(())
}

fn remove(path: &str) -> Result<()> {
    match fs::remove_file(path) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        result => Ok(result?),
    }
}

async fn change(action: &str, data: &Path) -> Result<()> {
    let _caller = loop {
        if let Some(file) = try_lock(CALLER)? {
            break file;
        }
        sleep(POLL).await;
    };
    let free = try_lock(OWNER)?.is_some();
    if action == "stop" {
        if free {
            return Ok(());
        }
        // macOS needs the peer to remain connected for the supervisor's UID check.
        let _connection = UnixStream::connect(CONTROL).await.context(
            "no Rust supervisor control socket; stop a legacy service with its own launcher",
        )?;
        while try_lock(OWNER)?.is_none() {
            sleep(POLL).await;
        }
        return Ok(());
    }
    let mut launched = if free {
        Some(
            process::Command::new(env::current_exe()?)
                .arg("supervise")
                .env("SKINK_AGENT_SERVICE_GOOSE_PATH_ROOT", data)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()?,
        )
    } else {
        None
    };
    loop {
        if let Some(child) = launched.as_mut() {
            if let Some(status) = child.try_wait()? {
                bail!("Skink supervisor exited during startup: {status}");
            }
        }
        if try_lock(OWNER)?.is_none() && healthy().await {
            return Ok(());
        }
        sleep(POLL).await;
    }
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Record {
    version: u8,
    acp_url: String,
    secret: String,
    cert_fingerprint: String,
    pid: u32,
    goose_pid: u32,
    started_at: String,
}

impl Record {
    fn publish(&self) -> Result<()> {
        let mut file = tempfile::NamedTempFile::new_in(".")?;
        serde_json::to_writer(&mut file, self)?;
        file.flush()?;
        file.persist(DISCOVERY)?;
        Ok(())
    }
}

async fn healthy() -> bool {
    let Ok(file) = File::open(DISCOVERY) else {
        return false;
    };
    if !file.metadata().is_ok_and(|m| {
        m.is_file() && m.mode() & 0o077 == 0 && m.uid() == unsafe { libc::geteuid() }
    }) {
        return false;
    }
    let Ok(r) = serde_json::from_reader::<_, Record>(file) else {
        return false;
    };
    let Some(port) = r
        .acp_url
        .strip_prefix("wss://127.0.0.1:")
        .and_then(|s| s.split_once("/acp?token="))
        .and_then(|(port, token)| {
            (token == r.secret && !token.is_empty())
                .then(|| port.parse::<u16>().ok())
                .flatten()
        })
    else {
        return false;
    };
    r.version == 1
        && [r.pid, r.goose_pid].into_iter().all(|pid| {
            i32::try_from(pid).is_ok_and(|pid| pid > 1 && unsafe { libc::kill(pid, 0) } == 0)
        })
        && probe(port, &r.cert_fingerprint).await
}

async fn probe(port: u16, pin: &str) -> bool {
    // The worker uses a self-signed certificate. Send no credentials and check
    // the live leaf against the fingerprint received on the private stdout pipe.
    let Ok(client) = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .tls_danger_accept_invalid_certs(true)
        .tls_info(true)
        .timeout(Duration::from_secs(2))
        .build()
    else {
        return false;
    };
    let Ok(response) = client
        .get(format!("https://127.0.0.1:{port}/status"))
        .send()
        .await
    else {
        return false;
    };
    let Some(cert) = response
        .extensions()
        .get::<reqwest::tls::TlsInfo>()
        .and_then(|info| info.peer_certificate())
    else {
        return false;
    };
    response.status() == 200
        && Sha256::digest(cert)
            .iter()
            .map(|byte| format!("{byte:02X}"))
            .collect::<String>()
            .eq_ignore_ascii_case(&pin.replace(':', ""))
}

async fn start_worker(child: &mut Child, port: u16, secret: &str) -> Result<()> {
    let mut lines = BufReader::new(child.stdout.take().context("missing worker output")?).lines();
    let fingerprint = loop {
        let line = lines
            .next_line()
            .await?
            .context("worker exited before TLS setup")?;
        if let Some(pin) = line.strip_prefix("GOOSED_CERT_FINGERPRINT=") {
            break pin.to_owned();
        }
    };
    tokio::spawn(async move { while let Ok(Some(_)) = lines.next_line().await {} });
    loop {
        if child.try_wait()?.is_some() {
            bail!("worker exited before becoming ready");
        }
        if probe(port, &fingerprint).await {
            break;
        }
        sleep(POLL).await;
    }
    Record {
        version: 1,
        acp_url: format!("wss://127.0.0.1:{port}/acp?token={secret}"),
        secret: secret.to_string(),
        cert_fingerprint: fingerprint,
        pid: process::id(),
        goose_pid: child.id().context("missing worker PID")?,
        started_at: chrono::Utc::now().to_rfc3339(),
    }
    .publish()
}

async fn terminate(child: &mut Child) -> Result<()> {
    if let Some(pid) = child.id() {
        // An unreaped direct child cannot have its PID reused.
        unsafe { libc::kill(pid as i32, libc::SIGTERM) };
        match timeout(Duration::from_secs(3), child.wait()).await {
            Ok(result) => {
                result?;
            }
            Err(_) => child.kill().await?,
        }
    }
    Ok(())
}

async fn supervise(data: &Path, listener: UnixListener) -> Result<()> {
    let mut term = signal(SignalKind::terminate())?;
    let mut interrupt = signal(SignalKind::interrupt())?;
    let shutdown = async {
        tokio::select! {
            _ = term.recv() => (),
            _ = interrupt.recv() => (),
            _ = async {
                while let Ok((stream, _)) = listener.accept().await {
                    if stream.peer_cred().is_ok_and(|cred| cred.uid() == unsafe { libc::geteuid() }) {
                        break;
                    }
                }
            } => (),
        }
    };
    tokio::pin!(shutdown);
    let secret = rand::random::<[u8; 32]>()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect::<String>();
    let mut port = 0;
    let mut failures = 0;
    loop {
        if port == 0 {
            port = TcpListener::bind(("127.0.0.1", 0))?.local_addr()?.port();
        }
        let mut child = tokio::process::Command::new(env::current_exe()?)
            .args([
                "serve",
                "--tls",
                "--platform",
                "desktop",
                "--enable-scheduler",
                "--host",
                "127.0.0.1",
                "--port",
            ])
            .arg(port.to_string())
            .env("GOOSE_SERVER__SECRET_KEY", &secret)
            .env("SKINK_SUPERVISED", "1")
            .current_dir(data)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .spawn()?;
        // Child::wait closes stdin unless we retain the supervisor liveness pipe.
        let _liveness = child.stdin.take();
        let began = Instant::now();
        let outcome = tokio::select! {
            _ = &mut shutdown => return terminate(&mut child).await,
            result = timeout(Duration::from_secs(15), start_worker(&mut child, port, &secret)) => result,
        };
        if matches!(outcome, Ok(Ok(()))) {
            tokio::select! {
                _ = &mut shutdown => return terminate(&mut child).await,
                status = child.wait() => { status?; }
            }
            remove(DISCOVERY)?;
            if began.elapsed() >= Duration::from_secs(30) {
                failures = 0;
            }
        } else {
            if child.try_wait()?.is_none() {
                child.kill().await?;
            }
            port = 0;
        }
        failures += 1;
        ensure!(failures < 5, "Skink worker failed repeatedly");
        tokio::select! {
            _ = &mut shutdown => return Ok(()),
            _ = sleep(Duration::from_secs(1 << (failures - 1))) => (),
        }
    }
}
