#!/usr/bin/env node
// Summarizes SKK-261's search-setup runs: every score.jsonl under a results
// folder, one row per setup and model.
//
//   node distro/model-eval/app/search-report.mjs <results dir>
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { host, measureRun, REDIRECT as OPAQUE } from './measure.mjs';
import { scoreResult } from './score.mjs';
import { TASKS } from './search-tasks.mjs';


const median = (xs) => {
  const s = xs.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)] : null;
};
const mean = (xs) => {
  const s = xs.filter((x) => Number.isFinite(x));
  return s.length ? s.reduce((a, b) => a + b, 0) / s.length : null;
};

export function summarize(rows) {
  const groups = new Map();
  for (const row of rows) {
    const key = `${row.setup}\t${row.model}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  return [...groups.entries()].map(([key, rs]) => {
    const [setup, model] = key.split('\t');
    // A robot check is the eval machine being blocked, not the model failing.
    const counted = rs.filter((r) => !r.reasons.includes('search-blocked'));
    const quotes = counted.flatMap((r) => r.quotes ?? []);
    const publishers = {};
    for (const r of counted)
      for (const [h, n] of Object.entries(r.requestsByPublisher ?? {}))
        publishers[h] = Math.max(publishers[h] ?? 0, n);
    return {
      setup,
      model,
      runs: rs.length,
      void: rs.length - counted.length,
      passed: counted.filter((r) => r.pass).length,
      searches: mean(counted.map((r) => r.searches)),
      retries: mean(counted.map((r) => r.retries)),
      failedActions: mean(counted.map((r) => r.failedActions)),
      opaqueUrls: counted.flatMap((r) => r.opened ?? []).filter((u) => OPAQUE.test(u)).length,
      quotesOnPage: `${quotes.filter((q) => q.onPage).length}/${quotes.length}`,
      medianSecs: median(counted.map((r) => r.secs)),
      factSecs: median(counted.filter((r) => r.id === 'fact').map((r) => r.secs)),
      medianTokens: median(counted.map((r) => r.tokens?.total)),
      maxRequestsPerPublisher: publishers,
    };
  });
}

export function readRows(dir) {
  const rows = [];
  for (const run of readdirSync(dir)) {
    const runDir = join(dir, run);
    if (!statSync(runDir).isDirectory()) continue;
    for (const rep of readdirSync(runDir)) {
      const file = join(runDir, rep, 'score.jsonl');
      let text;
      try {
        text = readFileSync(file, 'utf8');
      } catch {
        continue;
      }
      const model = run.replace(/^\d{4}-\d{2}-\d{2}-[AB]-/, '');
      for (const line of text.split('\n').filter(Boolean)) {
        const row = { model, ...JSON.parse(line), rep };
        // Score again from the saved run, so every row uses the current scorer.
        try {
          const result = JSON.parse(readFileSync(join(runDir, rep, `${row.id}.json`), 'utf8'));
          Object.assign(row, scoreResult(TASKS.find((t) => t.id === row.id), result), measureRun(result));
        } catch (e) {
          row.rescoreError = `${join(run, rep, `${row.id}.json`)}: ${e.message}`;
          console.error(`not rescored, kept its first score: ${row.rescoreError}`);
        }
        rows.push(row);
      }
    }
  }
  return rows;
}

const fmt = (x) => (x === null ? '-' : Number.isInteger(x) ? String(x) : x.toFixed(1));

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const dir = process.argv[2];
  if (!dir) {
    console.error('usage: search-report.mjs <results dir>');
    process.exit(2);
  }
  const rows = readRows(dir);
  console.log(
    '| model | setup | passed | void | searches | retries | failed actions | opaque URLs | quotes on page | median s | fact s | median tokens |'
  );
  console.log('|---|---|---|---|---|---|---|---|---|---|---|---|');
  for (const s of summarize(rows).sort((a, b) => a.model.localeCompare(b.model) || a.setup.localeCompare(b.setup)))
    console.log(
      `| ${s.model} | ${s.setup} | ${s.passed}/${s.runs - s.void} | ${s.void} | ${fmt(s.searches)} | ${fmt(s.retries)} | ${fmt(s.failedActions)} | ${s.opaqueUrls} | ${s.quotesOnPage} | ${fmt(s.medianSecs)} | ${fmt(s.factSecs)} | ${fmt(s.medianTokens)} |`
    );
  console.log('\nMost requests to one publisher in one run:\n');
  for (const s of summarize(rows)) {
    const top = Object.entries(s.maxRequestsPerPublisher)
      .filter(([h]) => h !== 'search-tool')
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([h, n]) => `${h} ${n}`)
      .join(', ');
    console.log(`- ${s.model} ${s.setup}: ${top || '-'}`);
  }
  console.log('\nPer run:\n');
  console.log('| model | setup | rep | task | pass | reasons | searches | opened | pane |');
  console.log('|---|---|---|---|---|---|---|---|---|');
  for (const r of rows)
    console.log(
      `| ${r.model} | ${r.setup} | ${r.rep} | ${r.id} | ${r.pass ? 'yes' : 'no'} | ${r.reasons.join(', ') || '-'} | ${r.searches} | ${(r.landed ?? r.opened ?? []).map(host).join(' → ') || '-'} | ${host(r.paneUrl ?? '') || '-'} |`
    );
}
