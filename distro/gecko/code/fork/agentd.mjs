// skink-agentd (spike): the always-on half of Paths 1 and 3b.
//
// Owns one long-lived `goose acp` process, whatever the browser is doing. The
// Gecko fork's UI (Skink panel in browser chrome, or Skink's own Gecko window)
// connects here over loopback HTTP + server-sent events with a token, sends the
// user's messages and carries out browser commands for goose. goose reaches the
// browser through mcp-shim.mjs (a stdio MCP server it starts), which asks this
// daemon over a Unix socket. If no browser UI is connected when goose needs one,
// the daemon launches the fork and waits for it.
//
//   node agentd.mjs <run dir> --mode panel|app [--script heartbeats.json]
import { execSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { appendFileSync, copyFileSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { createServer } from "node:http";
import { createServer as createNet } from "node:net";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

// Absolute: Firefox ignores a relative download folder and falls back to ~/Downloads.
const RUN = resolve(process.argv[2]);
const MODE = process.argv.includes("--mode") ? process.argv[process.argv.indexOf("--mode") + 1] : "panel";
const SCRIPT = process.argv.includes("--script") ? process.argv[process.argv.indexOf("--script") + 1] : null;
const FORK = process.env.FORK_APP ?? `${process.env.HOME}/Code/firefox-spike/obj-artifact/dist/Nightly.app/Contents/MacOS/firefox`;
const NO_GOOSE = process.argv.includes("--no-goose");
rmSync(RUN, { recursive: true, force: true });
for (const d of ["root/config/chatgpt_codex", "home", "xdg", "profile", "cwd", "downloads"]) mkdirSync(`${RUN}/${d}`, { recursive: true });
writeFileSync(`${RUN}/root/config/config.yaml`, "GOOSE_PROVIDER: chatgpt_codex\nGOOSE_MODEL: gpt-6.2-sol\nGOOSE_MODE: auto\nGOOSE_TELEMETRY_ENABLED: false\nextensions: {}\n");
if (!NO_GOOSE) copyFileSync(process.env.CODEX_TOKENS, `${RUN}/root/config/chatgpt_codex/tokens.json`);
writeFileSync(`${RUN}/profile/user.js`, [
  ["browser.shell.checkDefaultBrowser", false], ["browser.aboutwelcome.enabled", false], ["datareporting.policy.dataSubmissionEnabled", false],
  ["app.update.disabledForTesting", true], ["browser.startup.page", 0], ["browser.startup.homepage_override.mstone", "ignore"],
  ["skink.agent.enabled", MODE === "panel"], ["skink.app.enabled", MODE === "app"],
  // Test safety: downloads stay in the run dir, no real camera, a fixed location, no OS notifications.
  ["skink.spike.testHooks", true], ["browser.download.dir", `${RUN}/downloads`], ["browser.download.folderList", 2],
  ["browser.download.always_ask_before_handling_new_types", false], ["media.navigator.streams.fake", true],
  ["geo.provider.use_corelocation", false], ["geo.provider.network.url", `http://127.0.0.1:${process.env.FEATURES_PORT ?? 8792}/geo`],
  ["alerts.useSystemBackend", false], ["focusmanager.testmode", process.env.FOCUS_TESTMODE !== "0"], ["full-screen-api.macos-native-full-screen", false],
  ["signon.userInputRequiredToCapture.enabled", false], // the test form is prefilled, not typed
  ["security.notification_enable_delay", 0], // prompts take clicks at once in tests
  // On macOS the fork shares the installed Firefox's app data folder: keep its crash checks out of that folder.
  ["browser.crashReports.onDemand", false], ["browser.crashReports.unsubmittedCheck.enabled", false], ["browser.crashReports.cleanupCheck.enabled", false],
  // Printing in tests goes silently to a PDF in the run dir: never a real printer or a native dialog.
  ["print.always_print_silent", true], ["print_printer", "Mozilla Save to PDF"],
  ["print.printer_Mozilla_Save_to_PDF.print_to_file", true], ["print.printer_Mozilla_Save_to_PDF.print_to_filename", `${RUN}/downloads/printed.pdf`], ["signon.rememberSignons", true],
  ["devtools.console.stdout.chrome", true], ["browser.dom.window.dump.enabled", true], ["toolkit.crashreporter.enabled", false],
].map(([k, v]) => `user_pref("${k}", ${JSON.stringify(v)});`).join("\n") + "\n");

const LOG = `${RUN}/agentd.jsonl`;
const note = (o) => { appendFileSync(LOG, JSON.stringify({ t: Date.now(), ...o }) + "\n"); console.log(JSON.stringify(o).slice(0, 240)); };
const TOKEN = randomBytes(24).toString("base64url");

// ---------------------------------------------------------------- browser UI link (SSE + POST)
let ui = null; // the connected SSE response
const pendingCmds = new Map(); let cmdId = 0;
let uiWaiters = [];
const http = createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  if (url.searchParams.get("token") !== TOKEN || (req.headers.origin && req.headers.origin !== "null")) { res.writeHead(403).end(); return; }
  if (req.method === "GET" && url.pathname === "/events") {
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
    res.write(": hi\n\n");
    ui = res; note({ ev: "ui-connected" });
    uiWaiters.splice(0).forEach((f) => f());
    req.on("close", () => { if (ui === res) { ui = null; note({ ev: "ui-disconnected" }); } for (const [, p] of pendingCmds) p.reject(new Error("Browser closed")); pendingCmds.clear(); });
    return;
  }
  let body = ""; for await (const c of req) body += c;
  const msg = body ? JSON.parse(body) : {};
  if (url.pathname === "/prompt") { res.writeHead(202).end(); turn(msg.text, "user"); return; }
  if (url.pathname === "/cancel") { res.writeHead(202).end(); if (sessionId) send({ method: "session/cancel", params: { sessionId } }); return; }
  if (url.pathname === "/result") { res.writeHead(204).end(); const p = pendingCmds.get(msg.id); pendingCmds.delete(msg.id); p?.resolve(msg.result); return; }
  res.writeHead(404).end();
});
await new Promise((r) => http.listen(0, "127.0.0.1", r));
const AGENTD = `http://127.0.0.1:${http.address().port}?token=${TOKEN}`;
const push = (o) => ui?.write(`data: ${JSON.stringify(o)}\n\n`);

let ff = null;
function launchFork() {
  const args = ["--profile", `${RUN}/profile`, "--no-remote", "--new-instance"];
  if (MODE === "app") args.push("--chrome", "chrome://browser/content/skink/skink.xhtml");
  ff = spawn(FORK, args, { env: { ...process.env, SKINK_AGENTD: AGENTD, MOZ_CRASHREPORTER_DISABLE: "1" }, stdio: ["ignore", "ignore", "pipe"] });
  ff.stderr.on("data", (d) => appendFileSync(`${RUN}/fork.stderr`, d));
  ff.on("exit", (c) => { note({ ev: "fork-exit", code: c }); ff = null; });
  note({ ev: "fork-launch", mode: MODE });
}
async function browser(tool, args) {
  if (!ui) {
    const t0 = Date.now();
    if (!ff) launchFork();
    await new Promise((resolve, reject) => { uiWaiters.push(resolve); setTimeout(() => reject(new Error("Browser did not start")), 30000); });
    note({ ev: "ui-ready", ms: Date.now() - t0 });
  }
  const id = ++cmdId;
  const result = new Promise((resolve, reject) => {
    pendingCmds.set(id, { resolve, reject });
    setTimeout(() => { if (pendingCmds.delete(id)) resolve({ error: `no answer from the browser in 20 s (${tool})` }); }, 20000);
  });
  push({ type: "cmd", id, tool, args });
  return result;
}

// ---------------------------------------------------------------- goose's side: MCP shim over a Unix socket
const SOCK = `${RUN}/agentd.sock`;
createNet((sock) => {
  createInterface({ input: sock }).on("line", async (line) => {
    const { id, tool, args } = JSON.parse(line);
    const t0 = Date.now();
    let result;
    try { result = await browser(tool, args); } catch (e) { result = { error: String(e.message ?? e) }; }
    note({ ev: "call", tool, args, ms: Date.now() - t0, out: JSON.stringify(result).slice(0, 300) });
    sock.write(JSON.stringify({ id, result }) + "\n");
  });
}).listen(SOCK);

// ---------------------------------------------------------------- goose over ACP (stdio)
const goose = NO_GOOSE ? { exitCode: null, pid: process.pid, kill() {} } : spawn("/opt/homebrew/bin/goose", ["acp"], {
  env: { HOME: `${RUN}/home`, PATH: "/opt/homebrew/bin:/usr/bin:/bin", GOOSE_PATH_ROOT: `${RUN}/root`, XDG_CONFIG_HOME: `${RUN}/xdg`, GOOSE_DISABLE_KEYRING: "1" },
  stdio: ["pipe", "pipe", "pipe"],
});
if (!NO_GOOSE) goose.stderr.on("data", (d) => appendFileSync(`${RUN}/goose.stderr`, d));
let rid = 0; const waiting = new Map();
const send = (o) => goose.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...o }) + "\n");
const rpc = (method, params) => new Promise((resolve, reject) => { const i = ++rid; waiting.set(i, { resolve, reject }); send({ id: i, method, params }); });
if (!NO_GOOSE) createInterface({ input: goose.stdout }).on("line", (line) => {
  const m = JSON.parse(line);
  if (m.id != null && waiting.has(m.id) && !m.method) { const w = waiting.get(m.id); waiting.delete(m.id); m.error ? w.reject(new Error(JSON.stringify(m.error))) : w.resolve(m.result); return; }
  if (m.method === "session/update") {
    const u = m.params.update;
    if (u.sessionUpdate === "agent_message_chunk") push({ type: "chunk", text: u.content?.text ?? "" });
    else if (u.sessionUpdate === "tool_call") push({ type: "tool", title: u.title });
  } else if (m.method === "session/request_permission") {
    send({ id: m.id, result: { outcome: { outcome: "selected", optionId: m.params.options.find((o) => o.kind === "allow_once")?.optionId } } });
  } else if (m.id != null && m.method) send({ id: m.id, error: { code: -32601, message: "not supported" } });
});
if (!NO_GOOSE) await rpc("initialize", { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: "skink-agentd-spike", version: "0" } });
const shim = fileURLToPath(new URL("./mcp-shim.mjs", import.meta.url));
const { sessionId } = NO_GOOSE ? { sessionId: null } : await rpc("session/new", { cwd: `${RUN}/cwd`, mcpServers: [{ name: "browser", command: "/opt/homebrew/bin/node", args: [shim], env: [{ name: "AGENTD_SOCK", value: SOCK }] }] });
note({ ev: "ready", sessionId, agentd: `http://127.0.0.1:${http.address().port}`, mode: MODE });

let busy = Promise.resolve();
function turn(text, who) {
  busy = busy.then(async () => {
    const t0 = Date.now();
    push({ type: "turn", who, text });
    const r = await rpc("session/prompt", { sessionId, prompt: [{ type: "text", text }] }).catch((e) => ({ stopReason: "error: " + e.message }));
    push({ type: "end", stopReason: r.stopReason });
    note({ ev: "turn", who, text: text.slice(0, 120), stopReason: r.stopReason, ms: Date.now() - t0, browserRunning: Boolean(ff), uiConnected: Boolean(ui) });
  });
  return busy;
}

const ffPids = () => { try { return execSync(`pgrep -f -- "--profile ${RUN}/profile"`).toString().trim().split("\n").filter(Boolean); } catch { return []; } };
if (SCRIPT) {
  const { default: steps } = await import(SCRIPT);
  for (const s of steps) {
    if (s.wait) { await new Promise((r) => setTimeout(r, s.wait)); continue; }
    if (s.quit) { const p = ffPids(); execSync(`kill ${p.join(" ")} 2>/dev/null || true`); await new Promise((r) => setTimeout(r, 2500)); note({ step: "browser quit", killed: p.length, gooseAlive: goose.exitCode === null, uiConnected: Boolean(ui) }); continue; }
    if (s.mem) { const { treeRssMB } = await import("../treerss.mjs"); note({ step: "mem", name: s.mem, fork: ff ? treeRssMB(ff.pid) : null, goose: treeRssMB(goose.pid) }); continue; }
    if (s.focusLast) { const { tabs } = await browser("browser_tabs", { action: "list" }); const t = tabs.find((x) => x.agentTab) ?? tabs.at(-1); note({ step: "focus", value: await browser("browser_tabs", { action: "focus", tab: t.tab }) }); continue; }
    if (s.feature) {
      // One browser feature: act as the user, give the browser time, record what showed up.
      const t0 = Date.now();
      const prep = s.prep ? await browser("spike_chrome", { code: s.prep }).catch((e) => ({ error: String(e) })) : undefined;
      const act = s.click ? await browser("spike_click", { selector: s.click, button: s.button ?? 0, move: s.move, at: s.at }).catch((e) => ({ error: String(e) }))
        : s.code ? await browser("spike_chrome", { code: s.code }).catch((e) => ({ error: String(e) })) : null;
      await new Promise((r) => setTimeout(r, s.settle ?? 1200));
      const probe = await browser("spike_probe", {}).catch((e) => ({ error: String(e) }));
      const after = s.then ? await browser("spike_chrome", { code: s.then }).catch((e) => ({ error: String(e) })) : undefined;
      if (s.then) await new Promise((r) => setTimeout(r, 600));
      const final = s.then ? await browser("spike_probe", {}).catch((e) => ({ error: String(e) })) : undefined;
      note({ step: "feature", name: s.feature, ms: Date.now() - t0, prep: prep?.value, act, probe, after, final });
      continue;
    }
    if (s.check) {
      const t0 = Date.now();
      const value = await browser(s.tool, s.args).catch((e) => String(e));
      if (s.tool === "spike_screenshot" && value?.png) { writeFileSync(`${RUN}/${s.check}.png`, Buffer.from(value.png.split(",")[1], "base64")); note({ step: "screenshot", name: s.check }); continue; }
      note({ step: "check", name: s.check, ms: Date.now() - t0, value });
      if (String(value).includes("Browser did not start")) { note({ step: "abort", why: "browser UI never connected; see fork.stderr" }); for (const p of ffPids()) try { process.kill(Number(p)); } catch {} process.exit(3); }
      continue;
    }
    await turn(s.timer ? `[Scheduled check. No one is at the keyboard; this turn was started by a timer.] ${s.timer} Use the browser tools, then reply in one line.` : s.user, s.timer ? "timer" : "user");
  }
  rmSync(`${RUN}/root/config/chatgpt_codex/tokens.json`, { force: true });
  if (!process.argv.includes("--keep")) { goose.kill(); for (const p of ffPids()) try { process.kill(Number(p)); } catch {} setTimeout(() => process.exit(0), 500); }
}
