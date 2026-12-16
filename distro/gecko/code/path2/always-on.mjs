// Always-on check for Path 2. goose runs as its own long-lived ACP process
// (standing in for Skink's background agent). A timer, not a user, starts
// each turn. Firefox is quit in the middle; the agent must bring it back and
// manage tabs and windows by itself.
//
//   node always-on.mjs <run dir>     (fixtures on 127.0.0.1:8791)
import { execSync, spawn } from "node:child_process";
import { appendFileSync, copyFileSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const RUN = process.argv[2]; rmSync(RUN, { recursive: true, force: true });
for (const d of ["root/config/chatgpt_codex", "home", "xdg", "profile", "cwd"]) mkdirSync(`${RUN}/${d}`, { recursive: true });
writeFileSync(`${RUN}/root/config/config.yaml`, "GOOSE_PROVIDER: chatgpt_codex\nGOOSE_MODEL: gpt-6.2-sol\nGOOSE_MODE: auto\nGOOSE_TELEMETRY_ENABLED: false\nextensions: {}\n");
copyFileSync(process.env.CODEX_TOKENS, `${RUN}/root/config/chatgpt_codex/tokens.json`);
const LOG = `${RUN}/acp.jsonl`;
const note = (o) => { appendFileSync(LOG, JSON.stringify({ t: Date.now(), ...o }) + "\n"); console.log(JSON.stringify(o).slice(0, 220)); };
const front = () => { try { return execSync("lsappinfo info -only name `lsappinfo front`").toString().trim(); } catch { return "?"; } };
const ffPids = () => { try { return execSync(`pgrep -f -- "--profile ${RUN}/profile"`).toString().trim().split("\n").filter(Boolean); } catch { return []; } };

const goose = spawn("/opt/homebrew/bin/goose", ["acp"], {
  env: { HOME: `${RUN}/home`, PATH: "/opt/homebrew/bin:/usr/bin:/bin", GOOSE_PATH_ROOT: `${RUN}/root`, XDG_CONFIG_HOME: `${RUN}/xdg`, GOOSE_DISABLE_KEYRING: "1" },
  stdio: ["pipe", "pipe", "pipe"],
});
goose.stderr.on("data", (d) => appendFileSync(`${RUN}/goose.stderr`, d));
let id = 0; const waiting = new Map();
const send = (o) => goose.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...o }) + "\n");
const rpc = (method, params) => new Promise((resolve, reject) => { const i = ++id; waiting.set(i, { resolve, reject }); send({ id: i, method, params }); });
createInterface({ input: goose.stdout }).on("line", (line) => {
  const m = JSON.parse(line);
  if (m.id != null && waiting.has(m.id) && !m.method) { const w = waiting.get(m.id); waiting.delete(m.id); m.error ? w.reject(new Error(JSON.stringify(m.error))) : w.resolve(m.result); return; }
  if (m.method === "session/update") {
    const u = m.params.update;
    if (u.sessionUpdate === "tool_call") note({ ev: "tool_call", title: u.title, input: u.rawInput });
    else if (u.sessionUpdate === "agent_message_chunk") process.stdout.write(u.content?.text ?? "");
  } else if (m.method === "session/request_permission") {
    note({ ev: "permission", title: m.params.toolCall?.title });
    send({ id: m.id, result: { outcome: { outcome: "selected", optionId: m.params.options.find((o) => o.kind === "allow_once")?.optionId } } });
  } else if (m.id != null && m.method) send({ id: m.id, error: { code: -32601, message: "not supported" } });
});

await rpc("initialize", { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: "always-on-spike", version: "0" } });
const mcp = fileURLToPath(new URL("./firefox-pane-mcp.mjs", import.meta.url));
const { sessionId } = await rpc("session/new", { cwd: `${RUN}/cwd`, mcpServers: [{ name: "firefox", command: "/opt/homebrew/bin/node", args: [mcp],
  env: [{ name: "FFX_PROFILE", value: `${RUN}/profile` }, { name: "SPIKE_LOG", value: `${RUN}/calls.jsonl` }] }] });
note({ ev: "session", sessionId, firefoxRunning: ffPids().length > 0, gooseRss: execSync(`ps -o rss= -p ${goose.pid}`).toString().trim() });

const A = "http://127.0.0.1:8791";
const HEARTBEAT = (task) => `[Scheduled check. No one is at the keyboard; this turn was started by a timer.] ${task} Use the browser tools, then reply in one line.`;
const steps = [
  { name: "cold start: open a window and a tab", task: `Open ${A}/news in a new window, and ${A}/shop in a new tab, then focus the news tab.` },
  { name: "browser quit by the user", quit: true },
  { name: "agent alone again: relaunch and open", task: `Open ${A}/tools in a new tab and list the tools that page offers.` },
  { name: "close a tab it opened", task: "List the open tabs and close any tab showing the shop page." },
];
for (const s of steps) {
  if (s.quit) {
    const pids = ffPids(); execSync(`kill ${pids.join(" ")} 2>/dev/null || true`);
    await new Promise((r) => setTimeout(r, 2000));
    note({ step: s.name, killed: pids.length, firefoxRunning: ffPids().length > 0, gooseAlive: goose.exitCode === null });
    continue;
  }
  const before = front(); const t0 = Date.now();
  const r = await rpc("session/prompt", { sessionId, prompt: [{ type: "text", text: HEARTBEAT(s.task) }] });
  process.stdout.write("\n");
  note({ step: s.name, stopReason: r.stopReason, ms: Date.now() - t0, frontBefore: before, frontAfter: front(), firefoxRunning: ffPids().length > 0 });
}
rmSync(`${RUN}/root/config/chatgpt_codex/tokens.json`);
goose.kill(); for (const p of ffPids()) try { process.kill(Number(p)); } catch {}
setTimeout(() => process.exit(0), 500);
