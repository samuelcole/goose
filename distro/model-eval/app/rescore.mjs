#!/usr/bin/env node
// Scores saved app-eval runs again with the current scorer, so a scoring fix
// never needs the models run again. Prints one line per model folder.
//
//   node distro/model-eval/app/rescore.mjs <out>/<date>-<model> ...
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join, basename } from 'node:path';
import { TASKS } from './tasks.mjs';
import { scoreResult } from './score.mjs';

for (const dir of process.argv.slice(2)) {
  const rows = [];
  for (const r of readdirSync(dir).filter((d) => /^r\d+$/.test(d))) {
    for (const task of TASKS) {
      const file = join(dir, r, `${task.id}.json`);
      if (!existsSync(file)) continue;
      const result = JSON.parse(readFileSync(file, 'utf8'));
      const screen = join(dir, r, `${task.id}.app`, 'screen.txt');
      if (result.error === undefined && existsSync(screen))
        result.error = readFileSync(screen, 'utf8').match(/Ran into this error:[^\n]*/)?.[0] ?? '';
      rows.push({ id: task.id, ...scoreResult(task, result) });
    }
  }
  const cells = TASKS.map((t) => {
    const runs = rows.filter((x) => x.id === t.id);
    return `${t.id} ${runs.length ? `${runs.filter((x) => x.pass).length}/${runs.length}` : '-'}`;
  });
  const counts = {};
  for (const reason of rows.flatMap((x) => x.reasons)) counts[reason] = (counts[reason] ?? 0) + 1;
  const failures = Object.entries(counts).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ×${v}`).join(', ');
  console.log(`${basename(dir)}: ${rows.filter((x) => x.pass).length}/${rows.length} | ${cells.join(' | ')} | ${failures || '-'}`);
}
