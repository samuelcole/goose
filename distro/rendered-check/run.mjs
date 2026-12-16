// Rendered-check harness: starts this worktree's desktop app on a throwaway
// profile, attaches over CDP, and runs one phase file against it.
//
//   source bin/activate-hermit && (cd ui && pnpm install)
//   node distro/rendered-check/run.mjs <phase.mjs>
//
// A phase exports `async run({ win, browser, root, appPid, startedAt, log })`.
// `win` is the app's window (a Playwright Page); `startedAt` is in ms since the
// epoch, for ignoring console messages CDP replays from before the run.
//
// Environment:
//   WT           worktree to run (default: the one holding this file)
//   PORT         CDP port (default 9262); must be free
//   OUT          where app.log goes (default: the run's temp directory)
//   SEED_CONFIG  a directory copied to goose's config dir, e.g. a config.yaml
//                and a provider sign-in. Without it the app starts at first launch.
//   SEED_USERDATA a directory copied to the app's --user-data-dir, e.g. a
//                settings.json turning memory on ({"skinkMemory":{"backend":"milamem"}}, which keeps site maps and tools).
//                Never pre-write developerMode there (see the workflow's pitfalls).
//   GOOSE_BINARY a goose to run, for worktrees with no goose build
//   SKINK_USE_SHARED_AGENT_SERVICE, SKINK_AGENT_SERVICE_DIR
//                connect to the shared agent service (distro/agent-service), with
//                its discovery file in a throwaway directory. It outlives the
//                app: stop it with `skinkd.mjs stop` afterwards.
//
// The app gets a stripped environment: no API keys or provider hosts from
// your shell reach it or the goose it starts.
import { createRequire } from "node:module";
import { execFileSync, spawn } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const WT = resolve(
  process.env.WT ?? join(dirname(fileURLToPath(import.meta.url)), "../.."),
);
const PORT = Number(process.env.PORT ?? 9262);
const phaseFile = process.argv[2];
if (!phaseFile) {
  console.error("usage: node distro/rendered-check/run.mjs <phase.mjs>");
  process.exit(2);
}

const desktop = join(WT, "ui/desktop");
const { chromium } = createRequire(join(desktop, "package.json"))(
  "@playwright/test",
);

const portTaken = (() => {
  try {
    return execFileSync("lsof", ["-nP", `-iTCP:${PORT}`, "-sTCP:LISTEN"], {
      encoding: "utf8",
    }).trim();
  } catch {
    return "";
  }
})();
if (portTaken) {
  console.error(`port ${PORT} is in use; set PORT:\n${portTaken}`);
  process.exit(2);
}

const root = mkdtempSync(join(tmpdir(), "skink-rendered-"));
const userData = join(root, "userdata");
const gooseRoot = join(root, "goose");
mkdirSync(join(gooseRoot, "config"), { recursive: true });
if (process.env.SEED_USERDATA)
  cpSync(process.env.SEED_USERDATA, userData, { recursive: true });
const seeded = new Set(existsSync(userData) ? readdirSync(userData) : []);
if (process.env.SEED_CONFIG)
  cpSync(process.env.SEED_CONFIG, join(gooseRoot, "config"), {
    recursive: true,
  });
const OUT = process.env.OUT ?? root;
mkdirSync(OUT, { recursive: true });

// The shared agent service outlives the app, and its discovery file would
// otherwise land in the real ~/Library/Application Support/Skink.
function sharedAgentServiceEnv() {
  if (!process.env.SKINK_USE_SHARED_AGENT_SERVICE) return {};
  if (!process.env.SKINK_AGENT_SERVICE_DIR)
    throw new Error(
      "SKINK_USE_SHARED_AGENT_SERVICE needs a throwaway SKINK_AGENT_SERVICE_DIR",
    );
  return {
    SKINK_USE_SHARED_AGENT_SERVICE: process.env.SKINK_USE_SHARED_AGENT_SERVICE,
    SKINK_AGENT_SERVICE_DIR: process.env.SKINK_AGENT_SERVICE_DIR,
  };
}

const env = {
  PATH: process.env.PATH,
  HOME: process.env.HOME,
  TMPDIR: process.env.TMPDIR,
  USER: process.env.USER,
  LANG: process.env.LANG ?? "en_US.UTF-8",
  ...(process.env.GOOSE_BINARY && { GOOSE_BINARY: process.env.GOOSE_BINARY }),
  ...sharedAgentServiceEnv(),
  GOOSE_PATH_ROOT: gooseRoot,
  XDG_CONFIG_HOME: join(root, "xdg"),
  GOOSE_DISABLE_KEYRING: "1",
  ENABLE_PLAYWRIGHT: "true",
  PLAYWRIGHT_DEBUG_PORT: String(PORT),
};

const log = (...a) => console.log(new Date().toISOString().slice(11, 23), ...a);
const startedAt = Date.now();
// One `--` only: pnpm forwards a second one, and Electron ignores every flag after it.
const app = spawn(
  "pnpm",
  ["run", "start-gui", "--", `--user-data-dir=${userData}`],
  {
    cwd: desktop,
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
    env,
  },
);
let appLog = "";
app.stdout.on("data", (d) => (appLog += d));
app.stderr.on("data", (d) => (appLog += d));
log("worktree", WT, "root", root, "app pid", app.pid, "cdp", PORT);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let browser;
try {
  for (let i = 0; i < 1800 && !browser; i++) {
    try {
      browser = await chromium.connectOverCDP(`http://127.0.0.1:${PORT}`);
    } catch {
      await sleep(100);
    }
  }
  if (!browser)
    throw new Error("the app never opened its CDP port; see app.log");
  // Seeded files don't count: the app must have written its own there.
  if (
    !existsSync(userData) ||
    !readdirSync(userData).some((f) => !seeded.has(f))
  )
    throw new Error("the app did not use the throwaway --user-data-dir");
  let win;
  for (let i = 0; i < 300 && !win; i++) {
    // Another session's Vite may hold 5173, so the dev server can be on 517x.
    win = browser
      .contexts()
      .flatMap((c) => c.pages())
      .find((p) => /localhost:517\d/.test(p.url()));
    if (!win) await sleep(100);
  }
  if (!win) throw new Error("no app window on localhost:517x");
  await win.waitForFunction(
    () => document.getElementById("root")?.children.length > 0,
    null,
    {
      timeout: 60000,
    },
  );
  log("window", win.url());
  const phase = await import(pathToFileURL(resolve(phaseFile)).href);
  await phase.run({ win, browser, root, appPid: app.pid, startedAt, log });
} catch (e) {
  log("ERROR", e.stack ?? e);
  process.exitCode = 1;
} finally {
  writeFileSync(join(OUT, "app.log"), appLog);
  await browser?.close().catch(() => {});
  const stop = (signal) => {
    try {
      process.kill(-app.pid, signal);
    } catch {}
  };
  stop("SIGTERM");
  await sleep(2000);
  stop("SIGKILL");
  // Servers the app started outside its process group (the memory server)
  // still name the run's directory; they're ours to stop.
  try {
    const left = execFileSync("pgrep", ["-f", root], { encoding: "utf8" })
      .trim()
      .split("\n");
    for (const pid of left) process.kill(Number(pid), "SIGTERM");
    log("stopped leftover processes", left.join(" "));
  } catch {}
  log("app.log", join(OUT, "app.log"));
}
