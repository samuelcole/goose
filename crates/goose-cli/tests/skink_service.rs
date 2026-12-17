#![cfg(all(target_os = "macos", feature = "acp-http", feature = "scheduler"))]

use serde_json::Value;
use std::{
    fs,
    os::unix::fs::PermissionsExt,
    process::{Command, Stdio},
    time::{Duration, Instant},
};
use tempfile::TempDir;

struct Service(TempDir);

impl Service {
    fn command(&self, action: &str) -> Command {
        let mut command = Command::new(env!("CARGO_BIN_EXE_skink"));
        command
            .env_clear()
            .env("HOME", self.0.path())
            .env("PATH", "/usr/bin:/bin")
            .env("GOOSE_DISABLE_KEYRING", "1")
            .env("SKINK_AGENT_SERVICE_DIR", self.0.path())
            .env(
                "SKINK_AGENT_SERVICE_GOOSE_PATH_ROOT",
                self.0.path().join("data"),
            )
            .arg(action);
        command
    }

    fn discovery(&self) -> Option<Value> {
        let path = self.0.path().join("agent-service.json");
        let file = fs::File::open(path).ok()?;
        assert_eq!(file.metadata().unwrap().permissions().mode() & 0o777, 0o600);
        Some(serde_json::from_reader(file).unwrap())
    }
}

impl Drop for Service {
    fn drop(&mut self) {
        let _ = self.command("stop").output();
    }
}

#[test]
fn concurrent_start_recovery_and_shutdown() {
    let service = Service(tempfile::tempdir().unwrap());
    assert!(!service.command("status").output().unwrap().status.success());
    let starters: Vec<_> = (0..4)
        .map(|_| {
            service
                .command("start")
                .stdout(Stdio::piped())
                .stderr(Stdio::piped())
                .spawn()
                .unwrap()
        })
        .collect();
    for starter in starters {
        let output = starter.wait_with_output().unwrap();
        assert!(
            output.status.success(),
            "start failed: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        let record = service.discovery().unwrap();
        for bytes in [output.stdout, output.stderr] {
            assert!(!String::from_utf8_lossy(&bytes).contains(record["secret"].as_str().unwrap()));
        }
    }
    let before = service.discovery().unwrap();
    assert_eq!(before["version"], 1);
    assert!(before["acpUrl"]
        .as_str()
        .unwrap()
        .starts_with("wss://127.0.0.1:"));
    assert!(before["certFingerprint"].as_str().unwrap().len() >= 64);
    assert!(service.command("status").status().unwrap().success());
    assert!(service.command("start").status().unwrap().success());
    assert_eq!(service.discovery().unwrap()["pid"], before["pid"]);
    let pid = before["goosePid"].as_u64().unwrap();
    assert!(pid > 1);
    assert!(Command::new("/bin/kill")
        .args(["-KILL", &pid.to_string()])
        .status()
        .unwrap()
        .success());
    let deadline = Instant::now() + Duration::from_secs(30);
    loop {
        if let Some(after) = service.discovery().filter(|v| v["goosePid"] != pid) {
            assert_eq!(after["pid"], before["pid"]);
            assert!(after["acpUrl"] == before["acpUrl"]);
            assert_eq!(after["certFingerprint"], before["certFingerprint"]);
            break;
        }
        assert!(Instant::now() < deadline, "worker did not restart");
        std::thread::sleep(Duration::from_millis(100));
    }
    assert!(service.command("stop").status().unwrap().success());
    assert!(service.discovery().is_none());
    assert!(!service.command("status").output().unwrap().status.success());
}

#[test]
fn stale_discovery_is_not_a_signal_target() {
    let service = Service(tempfile::tempdir().unwrap());
    let path = service.0.path().join("agent-service.json");
    fs::write(path, r#"{"pid":0}"#).unwrap();
    assert!(!service.command("status").output().unwrap().status.success());
    assert!(service.command("stop").status().unwrap().success());
}

#[test]
fn cli_keeps_serve_distinct_from_start() {
    let service = Service(tempfile::tempdir().unwrap());
    let help = service.command("serve").arg("--help").output().unwrap();
    assert!(help.status.success());
    assert!(String::from_utf8_lossy(&help.stdout).contains("skink serve"));
    let output = service.command("completion").arg("fish").output().unwrap();
    assert!(output.status.success());
    let script = String::from_utf8(output.stdout).unwrap();
    for name in ["start", "status", "stop", "serve"] {
        assert!(
            script
                .lines()
                .any(|line| line.contains("-c skink") && line.contains(name)),
            "missing {name}"
        );
    }
}

#[test]
fn wrong_pin_and_supervisor_death() {
    let service = Service(tempfile::tempdir().unwrap());
    assert!(service.command("start").status().unwrap().success());
    let mut record = service.discovery().unwrap();
    record["certFingerprint"] = "00".repeat(32).into();
    fs::write(
        service.0.path().join("agent-service.json"),
        record.to_string(),
    )
    .unwrap();
    assert!(!service.command("status").output().unwrap().status.success());

    let supervisor = record["pid"].as_u64().unwrap();
    let worker = i32::try_from(record["goosePid"].as_u64().unwrap()).unwrap();
    assert!(supervisor > 1 && worker > 1);
    assert!(Command::new("/bin/kill")
        .args(["-KILL", &supervisor.to_string()])
        .status()
        .unwrap()
        .success());
    let deadline = Instant::now() + Duration::from_secs(10);
    while unsafe { libc::kill(worker, 0) } == 0 {
        assert!(Instant::now() < deadline, "orphaned worker");
        std::thread::sleep(Duration::from_millis(100));
    }
    assert!(service.command("start").status().unwrap().success());
    assert_ne!(service.discovery().unwrap()["pid"], supervisor);
    assert!(service.command("stop").status().unwrap().success());
    assert!(service.command("stop").status().unwrap().success());
}
