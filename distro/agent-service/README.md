# Shared agent service

One long-running `goose serve --enable-scheduler` per user, which several
clients use at once instead of each starting its own. The Skink desktop app
can use it behind a dev flag. Another ACP client, such as a browser, can find
it through the same discovery file. It keeps running when every client has
quit, so scheduled work still runs, and it restarts goose if goose crashes.

## Rust CLI on macOS

Build with `cargo build -p goose-cli --bin skink`. With the resulting executable
on your path, run `skink start`, `skink status` or `skink stop`. The executable
runs its own scheduler-enabled `skink serve` worker. It needs neither Node nor
a separate Goose installation. Plain `skink serve` stays in the foreground.
The lifecycle commands require the default `scheduler` and `acp-http` features.
The existing `goose` CLI is unchanged.

Start waits for a pinned TLS health check. Status returns nonzero when the
agent is unavailable. Neither prints connection details. The supervisor
restarts a crashed worker with increasing delays and exits after five rapid
failures. A worker exits if its supervisor dies. Stop uses a private local
socket, so a stale discovery record cannot target another process.

The Rust CLI and the development Node launcher below share the directory
overrides, locks and discovery file. Either can reuse a healthy agent.
Use the original launcher to stop a Node supervisor. To exercise the Node
client against Rust, set `SKINK_BINARY` to the absolute executable path when
running `tests/resume.test.mjs`. Packaging and client launch changes are separate.

## Node launcher for development

```js
import { ensureAgentService } from '<repo>/distro/agent-service/index.mjs';

const { acpUrl, secret, certFingerprint, pid } = await ensureAgentService();
```

If a healthy service is already running, `ensureAgentService` returns how to
reach it. Otherwise it starts one, as a detached process that outlives the
caller, and waits until it's ready. Two callers at once never start two
services (see [Starting only one](#starting-only-one)).

- `acpUrl`: `wss://127.0.0.1:<port>/acp?token=<secret>`, the same shape
  `buildLocalServeUrls` in `ui/desktop/src/gooseServe.ts` makes.
- `secret`: the token goose checks on every connection.
- `certFingerprint`: goose's self-signed TLS certificate. Pin it.
- `pid`: the supervisor's pid, which stays the same across goose restarts.

| Option | Meaning | Default |
| --- | --- | --- |
| `discoveryDir` | where the discovery file and lock live | `SKINK_AGENT_SERVICE_DIR`, else `~/Library/Application Support/Skink` |
| `goosePathRoot` | goose's data root | `SKINK_AGENT_SERVICE_GOOSE_PATH_ROOT`, then `GOOSE_PATH_ROOT`, else `~/Library/Application Support/Skink/goose` |
| `env` | extra environment for the service and its goose (for example `PATH`) | `{}` |
| `waitTimeoutMs` | how long to wait for another caller's start | `30000` |
| `startTimeoutMs` | how long to wait for our own start | `30000` |

`goosePathRoot` and `env` only matter to the call that starts the service; a
running service keeps what it was started with. The default data root matches
the desktop app's own (`ui/desktop/src/skink/gooseData.ts`), and the app
passes its resolved root explicitly anyway.

**Checks must pass a throwaway `discoveryDir` and `goosePathRoot`,** or set
the environment variables to one. Never let a check fall through to the real
folders.

## The desktop app

Start the app with `SKINK_USE_SHARED_AGENT_SERVICE=1` and it calls
`ensureAgentService` with its own `GOOSE_PATH_ROOT` and login-shell `PATH`,
then connects the way it connects to any external backend
(`ui/desktop/src/sharedAgentService.ts`). Without the flag nothing changes:
the app starts a private `goose serve`, as before. `GOOSE_EXTERNAL_BACKEND`
and a configured external backend in settings both take precedence over the
flag.

Inside Electron, `process.execPath` is the Electron binary, so the service
is started with `ELECTRON_RUN_AS_NODE=1`.

## Discovery file

`<discoveryDir>/agent-service.json`, mode `0600`, written to a temporary file
and renamed into place:

```json
{
  "version": 1,
  "acpUrl": "wss://127.0.0.1:PORT/acp?token=...",
  "secret": "...",
  "certFingerprint": "AA:BB:...",
  "pid": 12345,
  "goosePid": 12399,
  "startedAt": "2026-12-16T17:50:55.169Z"
}
```

A client should treat the file as a claim, not a fact: check that `goosePid`
is alive and that `https://127.0.0.1:PORT/status` answers with the pinned
certificate before trusting it. `ensureAgentService` does exactly that.

## Restarts

The supervisor (`skinkd.mjs run`) owns one `goose serve`. When goose exits
unexpectedly, it starts it again after a second, backing off up to 15 seconds
if starts keep failing, and rewrites the discovery file.

The token and port stay the same for the supervisor's whole life. goose keeps
its certificate under its data root, so that stays the same too. A client
that just retries the address it already has (the desktop app's reconnect
does) finds goose there again and can `session/load` its session. If the old
port can't be bound, goose starts on a new one, and clients must read the
discovery file again.

The supervisor stops on its own only when goose fails to start five times
in a row. Otherwise stop it with:

```sh
SKINK_AGENT_SERVICE_DIR=<dir> node distro/agent-service/skinkd.mjs stop
```

That stops goose and removes the discovery file.

## Starting only one

Two locks in the discovery directory decide everything. Both are macOS
`O_EXLOCK` opens (`lib/flock.mjs`): the kernel releases one the moment its
holder exits, however it exits, so there is never a stale lock to clear, and
lock files are never deleted.

- `agent-service.supervisor.lock` is held by the running supervisor for its
  whole life, from before it starts goose until it exits. A second supervisor
  can't take it and exits at once. While it's held, a supervisor is running,
  whether goose is starting, restarting or stopping.
- `agent-service.lock` is held by the one caller that is starting a
  supervisor. Other callers poll for the discovery file meanwhile.

A caller that holds `agent-service.lock` waits for the service to become
healthy, and starts a supervisor whenever none holds the supervisor lock: at
first, and again if the one it waited on exits.

A supervisor gives up when goose fails to start five times in a row (about
15 seconds of backoff), removes the discovery file and exits. The next caller
then starts a fresh one, with that caller's environment.

The `/status` probe opens a new TLS connection each time (`agent: false`). With
Node's default keep-alive agent, a resumed TLS session sometimes returned a
peer certificate without `fingerprint256`, so a healthy service looked like a
pin mismatch.

## How it reuses `gooseServe.ts`

The supervisor imports `startGooseServe` from `ui/desktop/src/gooseServe.ts`
rather than copying it, so the arguments, TLS setup and readiness check stay
the same as the desktop app's. The file has no Electron imports, and Node 24
strips TypeScript types itself. `lib/tsExtResolver.mjs` resolves that file's
extensionless relative imports to `.ts` files.

The readiness check runs before the certificate's fingerprint is known, so it
skips certificate validation (`lib/insecureFetch.mjs`). It only ever talks to
the goose process the supervisor just started. The fingerprint comes from that
process's own output, and every later check pins it (`lib/pinnedHttp.mjs`).

goose is started with `--platform desktop`, the only other value being `cli`.
That's right while the desktop app is the main client; revisit it when another
client depends on platform-specific defaults.

## Checks

Run under a stripped environment, so no provider keys reach goose:

```sh
NODE=$(command -v node)
env -i HOME=$(mktemp -d) PATH="$(dirname "$NODE"):/usr/bin:/bin" GOOSE_BINARY=<goose> \
  GOOSE_DISABLE_KEYRING=1 "$NODE" distro/agent-service/tests/supervisor.test.mjs
```

| Check | What it shows | Model |
| --- | --- | --- |
| `tests/supervisor.test.mjs` | starts once, even with two callers at once; restarts goose after a kill; an ACP turn starts | none (the turn fails against a closed local port) |
| `tests/races.test.mjs` | one lock holder at a time, and a dead holder frees the lock; a caller waits for a supervisor that is starting or restarting goose, and replaces one that exits; a second supervisor exits; a supervisor that can't start goose gives up | none (one check wraps goose to start slowly) |
| `tests/resume.test.mjs` | two clients at once, each with its own session in one store; after a crash both reconnect to the same address and `session/load` their sessions; a wrong token is refused | none |
| `tests/shared-memory.live.mjs` | a fact one client tells goose's built-in memory is recalled in another client's session | real; set `SKINK_LIVE_CODEX_TOKENS` |
| `tests/scheduler.live.mjs` | a scheduled job runs with no client connected | real; set `SKINK_LIVE_CODEX_TOKENS` and `GOOSE_BINARY` |
| `tests/rendered-shared.phase.mjs` | the desktop app starts or reuses the service and gets a reply through it | real; a phase for `distro/rendered-check/run.mjs` |

The live checks copy the sign-in into a throwaway data root and delete it
afterwards. For the rendered check, set `SKINK_USE_SHARED_AGENT_SERVICE=1`,
a throwaway `SKINK_AGENT_SERVICE_DIR` (the runner refuses the flag without
one) and `SEED_CONFIG` with a provider sign-in. Then stop the service with
`skinkd.mjs stop`, since it outlives the app.

## Not yet

- **Skink's own memory.** The desktop app runs Skink's memory server in its
  own process, so other clients of this service don't reach it, and it stops
  with the app. Only goose's built-in memory is shared today.
- **Starting at login.** The service starts on first use; nothing installs a
  login item.
- **Sleep.** Scheduled work after the Mac sleeps and wakes hasn't been checked.
- **Packaged builds.** The module isn't bundled into the app.
- **A killed supervisor's goose.** goose is a separate process. If the
  supervisor is killed outright (SIGKILL), goose keeps serving, but nothing
  restarts it, and `skinkd.mjs stop` can't reach it, since the discovery
  file names the dead supervisor. The next caller that finds goose unhealthy
  starts a new supervisor. Stop a supervisor with SIGTERM or `stop`.
- **A supervisor that dies at once.** If a new supervisor exits right away
  every time (say it can't create its folders), a waiting caller starts
  another one about every 200 ms until its timeout.
