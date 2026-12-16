# Skink agent service supervisor (SKK-299, Unit A)

A reusable Node module that ensures one `goose serve --enable-scheduler`
instance is running on this machine, publishes its connection details, and
keeps it alive across crashes — independent of whatever process asked for
it. This is the shared piece that lets the Skink desktop app and (later,
under SKK-301) Firefox talk to one real agent instead of each spawning their
own.

Mac only. No login item / LaunchAgent in this round: the first caller to
`ensureAgentService()` lazily starts the supervisor if nothing is running
yet. No Firefox-side code, no Skink-app settings UI, no goose Rust changes.

## Module API

```js
import { ensureAgentService } from 'distro/agent-service/index.mjs';

const { acpUrl, secret, certFingerprint, pid } = await ensureAgentService();
```

`ensureAgentService(opts?)` returns a promise for
`{ acpUrl, secret, certFingerprint, pid }`:

- If a live, healthy instance is already running (its discovery file is
  present, its `goosePid` is alive, and a pinned `/status` probe against its
  recorded `certFingerprint` succeeds), that instance's details are returned
  without starting anything.
- Otherwise, exactly one caller spawns a new detached, unref'd supervisor
  process and waits for it to publish a fresh discovery file. Concurrent
  callers never start two instances (see **Race safety** below).

`pid` is the **supervisor's** pid (stable across goose-child crashes and
respawns within that supervisor's lifetime), not the `goose serve` child's
pid. A caller that needs the live child's pid reads `goosePid` from the
discovery file directly.

`opts`:

| key | meaning | default |
| --- | --- | --- |
| `discoveryDir` | override `SKINK_AGENT_SERVICE_DIR` | see below |
| `goosePathRoot` | override the shared `GOOSE_PATH_ROOT` | see below |
| `env` | extra env vars passed to the spawned supervisor (and from there, to its `goose serve` child) | `{}` |
| `waitTimeoutMs` | how long to wait on another process's in-flight start | `30000` |
| `startTimeoutMs` | how long to wait for our own spawned supervisor to come up | `30000` |

**Every test run must pass `discoveryDir` and `goosePathRoot` pointing at a
throwaway `mktemp -d`, or set the env vars below to one.** Never let a test
fall through to the real defaults.

## Discovery file

`path.join(<discoveryDir>, 'agent-service.json')`, where `discoveryDir`
defaults to `path.join(os.homedir(), 'Library', 'Application Support',
'Skink')` and is overridable via `SKINK_AGENT_SERVICE_DIR` (a directory; the
file inside it is always named `agent-service.json`).

Written atomically (temp file in the same directory, then rename), mode
`0600`:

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

`pid` is the supervisor; `goosePid` is its current `goose serve` child.
Both `port` and `secret` are fresh on every (re)spawn, since the port is
OS-assigned (bind-to-0, exactly like `findAvailablePort` in
`ui/desktop/src/gooseServe.ts`) and the supervisor mints a new random secret
each time it starts a child.

**Correction to the original design note:** the brief described goose as
minting "a fresh TLS identity per run." In practice `goose serve`'s
self-signed certificate is *cached* under `Paths::config_dir().join("tls")`
(`crates/goose/src/acp/transport/tls.rs`), which follows `GOOSE_PATH_ROOT`.
Since the supervisor always uses the same `GOOSE_PATH_ROOT` across
respawns, `certFingerprint` will usually stay the same across a respawn in
practice (it only changes if that cache is cleared or `GOOSE_PATH_ROOT`
changes). The discovery file is still rewritten after every respawn with
whatever the child's stdout actually reports, so this is handled correctly
either way — it just isn't the rotation the brief assumed.

## GOOSE_PATH_ROOT

Mirrors `ui/desktop/src/skink/gooseData.ts`'s own default: Electron's
`userData` dir (`~/Library/Application Support/Skink` on this app, on
macOS), joined with `goose`. Resolution order:

1. `opts.goosePathRoot`
2. `SKINK_AGENT_SERVICE_GOOSE_PATH_ROOT`
3. `GOOSE_PATH_ROOT` (if already set in the calling process's env)
4. `~/Library/Application Support/Skink/goose`

The brief offered an escape hatch to make this a required parameter with no
default if resolving it from outside Electron was genuinely unclear. It
wasn't: `gooseData.ts`'s own default is just `path.join(userDataDir,
'goose')`, and Electron's `userData` for an app named "Skink" on macOS is
the well-known `~/Library/Application Support/Skink`, which is also exactly
where this module's own discovery dir default already lives. **Flagging
this loudly for the desktop-integration unit anyway**, since it's a
deliberate deviation from "no built-in default": if the app resolves
`appConfig.GOOSE_PATH_ROOT` any other way (e.g. a user override, a
non-default `userData` path), pass it explicitly as `opts.goosePathRoot` (or
set `GOOSE_PATH_ROOT` in the calling process before calling
`ensureAgentService`) rather than relying on this module's default.

## `--platform`

`goose-cli`'s `Serve` subcommand only has two `ServePlatform` values, `Cli`
(its own default) and `Desktop`. There's no third "shared service" value.
Since today's only real consumer is the Skink desktop app, and
`GoosePlatform::GooseDesktop` changes some extension-enablement defaults
(`crates/goose/src/agents/extension_manager/mod.rs`) that the Skink app
likely expects, this module always passes `--platform desktop`, per the
brief's own fallback guidance. **Point to revisit**: once a non-desktop
caller (Firefox, under SKK-301) exists, reconsider whether `desktop` is
still the right choice for every peer, or whether platform should vary by
caller/session rather than by the one shared server process.

## Race safety

Two concurrent `ensureAgentService()` callers (in the same process or
different ones) must never start two separate `goose serve` instances.

Each caller loops: probe for an existing healthy instance; if none, try to
acquire an exclusive lockfile (`agent-service.lock`, created with the
`wx`/`O_EXCL` flag, so only one opener can ever succeed on a given
filesystem); the winner re-checks health once more (in case the previous
holder just finished) and only then spawns a supervisor and waits for its
discovery file; everyone else just polls for the winner's discovery file to
become healthy, bounded by `waitTimeoutMs`.

A lockfile left behind by a process that died before releasing it is
detected by checking whether its recorded pid (`process.kill(pid, 0)`) is
still alive, and removed so a new caller isn't stuck behind a holder that no
longer exists. Health itself is: discovery file present and parses as a v1
record, its `goosePid` is alive, and a pinned HTTPS GET of `/status`
succeeds with a certificate fingerprint matching the recorded
`certFingerprint` exactly (trust-on-first-use pinning, read from the child's
own stdout when it was started — never from the network).

**Known pitfall worth recording** (fixed in this unit, see
`lib/pinnedHttp.mjs` and `lib/insecureFetch.mjs`): the pinned status probe's
first version used Node's default keep-alive `https.Agent`. Under
concurrent polling, a resumed TLS session sometimes handed back a peer
certificate with no `fingerprint256`, which looked exactly like a pin
mismatch (`statusCode: 200, fingerprintMatches: false`) even though the
connection was genuinely healthy — and caused two concurrent
`ensureAgentService()` callers to both decide to spawn a second instance.
Every probe now passes `agent: false` to force a fresh TLS handshake, which
always returns the full peer certificate.

## Supervisor (`skinkd.mjs`)

`node distro/agent-service/skinkd.mjs run` is exactly the detached process
`ensureAgentService` spawns. It owns one `goose serve` child: starts it with
a fresh random secret, TLS on, `--enable-scheduler`, `--platform desktop`,
writes the discovery file once it's ready, and on that child's unexpected
exit waits (1s, doubling up to 15s on repeated failures to start) and
respawns it, rewriting the discovery file each time. **It never exits on
its own — there is no idle-timeout shutdown in this round.** That's a known
limitation, not an oversight: closing it is `node
distro/agent-service/skinkd.mjs stop` (reads the discovery file, sends
`SIGTERM` to the supervisor pid, which cleans up its current `goose serve`
child and removes the discovery file before exiting), or just killing the
supervisor pid directly. There's no settings-UI affordance for this; the
brief said a bare CLI command was enough.

`startGooseServe` and `buildLocalServeUrls` are imported directly from
`ui/desktop/src/gooseServe.ts` (see **Importing gooseServe.ts** below)
rather than reimplemented, so TLS setup, the readiness poll, the exact CLI
args, and the `GOOSED_CERT_FINGERPRINT=` stdout parsing stay one piece of
code shared with the desktop app.

## Importing `gooseServe.ts` from `distro/`

Tried first, as the brief asked, and it worked: `ui/desktop/src/gooseServe.ts`
has zero Electron imports, so plain `node` (the project's pinned `^24.22.3`,
confirmed with `./bin/node --version`) runs it directly. Node 22+ already
strips TypeScript's type syntax from `.ts` files for free; the only other
obstacle was gooseServe.ts's own extensionless relative import
(`./startupDiagnostics`), which plain ESM resolution rejects. The fix
(`lib/tsExtResolver.mjs`, registered via `node:module`'s `register()` in
`lib/gooseServeBridge.mjs`) is a ~15-line module customization hook, pure
Node stdlib, zero new dependencies: it only widens resolution for a relative
specifier that already failed to resolve as written, and only when a
matching `.ts` file actually exists next to the importer. This isn't a
build step (no transpiler, no bundler, nothing written to disk) — it's
judged in-scope rather than something to escalate.

`startGooseServe`'s own readiness poll needs a `readinessFetch` that can
reach the child over `https://` before any fingerprint is known — the
desktop app does this with Electron's `net.fetch` plus a
`certificate-error` trust hook, which is Electron-only machinery.
`lib/insecureFetch.mjs` is the plain-Node equivalent: it skips TLS chain
validation, which is fine here because the trust decision for *this one
readiness probe* is "we just forked this child ourselves", not anything
received over the wire. The certificate's fingerprint is read from that
same child's stdout, and is what every *later, pinned* check
(`lib/pinnedHttp.mjs`) verifies against.

## Testing

```
node distro/agent-service/tests/supervisor.test.mjs
```

Plain asserts, non-zero exit on failure, no test runner. Always uses
`fs.mkdtempSync` for both `discoveryDir` and `goosePathRoot` — never the
real paths. Sets `GOOSE_BINARY=/opt/homebrew/bin/goose` if unset. Cleans up
its supervisor (via `skinkd.mjs stop`, falling back to a direct `SIGTERM`)
and both temp directories in a `finally`, whatever happens.
