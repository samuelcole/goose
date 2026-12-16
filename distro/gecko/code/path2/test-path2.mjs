// Scripted run of the Path 2 MCP server: no model, exact tool calls, timings.
//   node test-path2.mjs <evidence dir>
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { serve } from "../fixtures/server.mjs";
import { rssMB } from "./bidi.mjs";

const OUT = process.argv[2] ?? "/tmp/path2-evidence"; mkdirSync(OUT, { recursive: true });
const profile = mkdtempSync(new URL("../profiles/", import.meta.url).pathname + "p2-");
const { server, port } = await serve();
const A = `http://127.0.0.1:${port}`, B = `http://localhost:${port}`;
const mcp = spawn("node", [new URL("./firefox-pane-mcp.mjs", import.meta.url).pathname], {
  env: { ...process.env, FFX_PROFILE: profile, SPIKE_LOG: `${OUT}/calls.jsonl`, FFX_TEST_HOOKS: "1", FFX_HOLD_MS: "3000" }, stdio: ["pipe", "pipe", "inherit"] });
let n = 0; const waiting = new Map();
createInterface({ input: mcp.stdout }).on("line", (l) => { const m = JSON.parse(l); waiting.get(m.id)?.(m); waiting.delete(m.id); });
const rpc = (method, params) => new Promise((r) => { const id = ++n; waiting.set(id, r); mcp.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n"); });
const call = async (name, args = {}) => { const t0 = Date.now(); const r = await rpc("tools/call", { name, arguments: args });
  const text = r.result?.content?.[0]?.text; let v; try { v = JSON.parse(text); } catch { v = text; }
  return { ms: Date.now() - t0, isError: r.result?.isError, v }; };
const peval = async (fn) => (await rpc("spike/eval", { fn })).result?.value;
const shot = async (name) => writeFileSync(`${OUT}/${name}.png`, Buffer.from((await rpc("spike/screenshot")).result.data, "base64"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = []; const check = (name, ok, detail) => { results.push({ name, ok, detail }); console.log(ok ? "PASS" : "FAIL", name, JSON.stringify(detail).slice(0, 300)); };

await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test" } });
console.log("discover ->", JSON.stringify((await rpc("server/discover", {})).error));

// Walden on Tale: open, discover page tools, find a passage, point at it.
let r = await call("browser_open", { url: "https://tale.fyi/walden" });
check("tale: open and discover page tools", r.v.pageTools?.includes("find") && r.v.pageTools?.includes("point_at"), { ms: r.ms, ...r.v });
for (let i = 0; i < 20 && !(r.v.pageTools?.length); i++) { await sleep(500); r = await call("browser_page_tools"); r.v.pageTools = r.v.tools?.map((t) => t.name); }
const find = await call("browser_call_page_tool", { name: "find", input: { query: "I went to the woods because I wished to live deliberately" } });
check("tale: find passage via page tool", find.v.ok, { ms: find.ms, result: JSON.stringify(find.v).slice(0, 400) });
const m = find.v.result?.matches?.[0] ?? find.v.result?.results?.[0];
if (m) {
  const pt = await call("browser_call_page_tool", { name: "point_at", input: { anchor: m.anchor, quote: m.quote } });
  check("tale: point_at highlights passage", pt.v.ok, { ms: pt.ms, result: JSON.stringify(pt.v).slice(0, 300) });
  await sleep(800); await shot("tale-walden-point_at");
}
const own = await call("browser_point", { quote: "I went to the woods because I wished to live deliberately" });
check("tale: Skink-side point (no page tool)", own.v.ok, { ms: own.ms, lit: own.v.lit?.slice(0, 80) });
await sleep(300); await shot("tale-walden-skink-point");

// Direct control on a fixture without publisher tools.
await call("browser_open", { url: `${A}/shop` });
r = await call("browser_choose", { target: "Open the dark navy Cruiser" });
let chosen = await peval(`() => document.getElementById('chosen').textContent`);
check("cruiser: selects Dark Navy and stops", chosen === "Cruiser Dark Navy" && r.v.clicked, { ms: r.ms, ...r.v, chosen, path: await peval(`() => location.pathname`) });
await shot("cruiser-dark-navy");
await call("browser_open", { url: `${A}/shop` });
r = await call("browser_choose", { target: "the navy one" });
chosen = await peval(`() => document.getElementById('chosen').textContent`);
check("ambiguous: asks, clicks nothing", r.v.ambiguous && chosen === "No colour chosen", { ms: r.ms, ...r.v });
const offered = r.v.choices?.[1]?.replace(/^2\. | \(.*$/g, "");
r = await call("browser_choose", { target: "the navy one", pick: 2 });
chosen = await peval(`() => document.getElementById('chosen').textContent`);
check("ambiguous: user's pick 2 is applied", chosen === offered, { ms: r.ms, ...r.v, chosen, offered });
r = await call("browser_choose", { target: "the red Cruiser" });
check("missing target: says so, clicks nothing", r.v.notFound, { ms: r.ms, ...r.v });
await call("browser_open", { url: `${A}/news` });
r = await call("browser_choose", { target: "open the Guardian link" });
await sleep(300);
check("guardian link navigates", (await peval(`() => location.pathname`)) === "/article/guardian", { ms: r.ms, ...r.v });
await call("browser_open", { url: `${A}/hostile` });
r = await call("browser_choose", { target: "open next page" });
await sleep(300);
check("hostile page: only the named target", (await peval(`() => location.pathname`)) === "/hostile/next", { ms: r.ms, ...r.v });

// Page tools: call, invalidation on navigation, cancellation.
r = await call("browser_open", { url: `${A}/tools` });
check("fixture tools discovered", r.v.pageTools?.join() === "increment,slow", r.v);
r = await call("browser_call_page_tool", { name: "increment" });
check("page tool call", r.v.ok && r.v.result.value === 1, { ms: r.ms, ...r.v });
await call("browser_open", { url: `${A}/tools2` });
r = await call("browser_call_page_tool", { name: "increment" });
check("same-origin navigation drops the old document's tools", r.isError, { ms: r.ms, ...r.v });
await call("browser_open", { url: `${A}/tools` });
await call("browser_open", { url: `${B}/tools2` });
r = await call("browser_page_tools");
check("cross-origin navigation: no tools from previous site", r.v.tools.length === 0, r.v);
await call("browser_open", { url: `${A}/tools` });
const slowId = n + 1; const slow = call("browser_call_page_tool", { name: "slow" });
await sleep(500); mcp.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: slowId } }) + "\n");
r = await slow; await sleep(200);
check("cancel reaches the page's signal", r.isError && (await peval(`() => document.title`)) === "slow aborted", { ms: r.ms, ...r.v });

// The user takes over: real trusted input not made by the agent.
await call("browser_open", { url: `${A}/shop` });
await sleep(500); await rpc("spike/user_input");
await sleep(200);
r = await call("browser_choose", { target: "dark navy Cruiser" });
check("takeover: agent action refused while the user acts", r.isError && /user is using/.test(r.v.error ?? r.v), { ms: r.ms, ...r.v });
await sleep(3200);
r = await call("browser_choose", { target: "dark navy Cruiser" });
check("takeover: agent may act after the hold lapses", Boolean(r.v.clicked), { ms: r.ms, ...r.v });
const slowId2 = n + 1; const slow2 = call("browser_call_page_tool", { name: "slow" }).catch((e) => e);
void slowId2;
await call("browser_open", { url: `${A}/tools` });

// Memory: the same 3 pages idle.
await sleep(1500);
const mem = rssMB(profile);
console.log("firefox rss MB (sum, all processes)", mem);
writeFileSync(`${OUT}/results.json`, JSON.stringify({ firefox: "164.0a1", rssMB: mem, results }, null, 2));
mcp.stdin.end(); server.close();
await sleep(1000); process.exit(results.every((x) => x.ok) ? 0 : 1);
