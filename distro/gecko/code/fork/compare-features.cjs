// One line per feature per run: what showed (windows, popups), what the cleanup/then step saw, and the page's new log lines.
const fs = require("fs");
const runs = process.argv.slice(2);
const rows = new Map();
for (const run of runs) {
  let prevLog = [];
  for (const l of fs.readFileSync(`${run}/agentd.jsonl`, "utf8").trim().split("\n")) {
    const o = JSON.parse(l);
    if (!o.name) continue;
    const p = o.probe?.value ?? {};
    const shown = [...(p.windows ?? []).map((w) => "win:" + w.href.split("/").pop().split("?")[0]), ...(p.popups ?? []).map((x) => "pop:" + x.id)];
    const log = (o.final?.page ?? "").split("\n");
    const added = log.filter((x, i) => prevLog[i] !== x && x !== "LOG:" && x !== "ready").slice(-2);
    prevLog = log;
    const then = o.after?.value && JSON.stringify(o.after.value) !== "[]" ? JSON.stringify(o.after.value) : "";
    const act = o.act?.error ?? o.act?.value?.error ?? (o.value?.error ? o.value.error : "");
    const cell = [shown.join(","), then, added.join(" ; "), act].filter(Boolean).join(" | ").slice(0, 230);
    if (!rows.has(o.name)) rows.set(o.name, []);
    rows.get(o.name)[runs.indexOf(run)] = cell;
  }
}
for (const [name, cells] of rows) {
  console.log(`## ${name}`);
  cells.forEach((c, i) => console.log(`   ${runs[i].split("/").pop().padEnd(18)} ${c ?? "-"}`));
}
