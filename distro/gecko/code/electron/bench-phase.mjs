// Electron baseline for the Gecko spike: same pages, same measurements.
//   GOOSE_BINARY=… SEED_CONFIG=<dir> OUT=<dir> node distro/rendered-check/run.mjs .spike/electron/bench-phase.mjs
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

const TALE = "https://tale.fyi/walden";
const treeRssMB = (root) => {
  const rows = execFileSync("ps", ["-axo", "pid=,ppid=,rss="], { encoding: "utf8" }).trim().split("\n").map((l) => l.trim().split(/\s+/).map(Number));
  const kids = new Map();
  for (const [p, pp] of rows) kids.set(pp, [...(kids.get(pp) ?? []), p]);
  const rss = new Map(rows.map(([p, , r]) => [p, r]));
  const seen = [], stack = [root];
  while (stack.length) { const p = stack.pop(); seen.push(p); stack.push(...(kids.get(p) ?? [])); }
  return { procs: seen.length, mb: Math.round(seen.reduce((s, p) => s + (rss.get(p) ?? 0), 0) / 1024) };
};

export async function run({ win, browser, startedAt, log }) {
  const out = { launchToWindowMs: Date.now() - startedAt };
  const mainPid = Number(execFileSync("pgrep", ["-f", "--", `user-data-dir=.*skink-rendered.*userdata`], { encoding: "utf8" }).trim().split("\n")[0]);
  const electronRoot = Number(execFileSync("ps", ["-o", "ppid=", "-p", String(mainPid)], { encoding: "utf8" }).trim());
  out.idle = treeRssMB(mainPid);
  await win.evaluate(() => {
    window.__tools = [];
    window.electron.webPane.onEvent((e) => e.type === "tools" && window.__tools.push({ t: performance.now(), documentId: e.documentId, names: (e.tools ?? []).map((x) => x.name) }));
  });
  await win.getByTestId("web-pane-open").click();
  const t0 = await win.evaluate(() => performance.now());
  const address = win.getByTestId("web-pane-address");
  await address.fill(TALE);
  await address.press("Enter");
  let last;
  for (let i = 0; i < 200; i++) {
    last = await win.evaluate(() => window.__tools.at(-1));
    if (last?.names.includes("point_at")) break;
    await win.waitForTimeout(50);
  }
  out.openToReaderToolsMs = Math.round(last.t - t0);
  out.toolCount = last.names.length;
  const sessionId = await win.evaluate(async () => (await import("/src/acp/webPane.ts")).getOpenWebPaneIds()[0]);
  const time = (fn, args) => win.evaluate(async ([fn, args]) => {
    const t = performance.now();
    const r = await window.electron.webPane[fn](...args);
    return { ms: Math.round(performance.now() - t), ok: r != null, sample: JSON.stringify(r)?.slice(0, 160) };
  }, [fn, args]);
  out.find = await time("callTool", [sessionId, last.documentId, "c1", "find", { query: "I went to the woods because I wished to live deliberately" }]);
  out.point_at = await time("callTool", [sessionId, last.documentId, "c2", "point_at", { anchor: "where-i-lived-and-what-i-lived-for-p19" }]);
  out.read = await time("read", [sessionId, 4000]);
  out.snapshot = await time("snapshot", [sessionId, 4000]);
  await win.waitForTimeout(3000);
  out.withTale = treeRssMB(mainPid);
  out.withTaleInclGooseAndVite = treeRssMB(electronRoot);
  log(JSON.stringify(out, null, 1));
  if (process.env.OUT) writeFileSync(join(process.env.OUT, "electron-bench.json"), JSON.stringify(out, null, 1));
}
