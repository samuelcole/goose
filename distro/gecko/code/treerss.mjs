import { execFileSync } from "node:child_process";
export const treeRssMB = (root) => {
  const rows = execFileSync("ps", ["-axo", "pid=,ppid=,rss="], { encoding: "utf8" }).trim().split("\n").map((l) => l.trim().split(/\s+/).map(Number));
  const kids = new Map();
  for (const [p, pp] of rows) kids.set(pp, [...(kids.get(pp) ?? []), p]);
  const rss = new Map(rows.map(([p, , r]) => [p, r]));
  const seen = [], stack = [root];
  while (stack.length) { const p = stack.pop(); seen.push(p); stack.push(...(kids.get(p) ?? [])); }
  return { procs: seen.length, mb: Math.round(seen.reduce((s, p) => s + (rss.get(p) ?? 0), 0) / 1024) };
};
