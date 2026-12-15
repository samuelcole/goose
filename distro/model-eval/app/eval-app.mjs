#!/usr/bin/env node
// Runs the app eval: each task in a fresh copy of the desktop app, with a
// model already chosen, on the real web. See ../README.md.
//
//   node distro/model-eval/app/eval-app.mjs [-d] [-r repeats] [-t task,task] [-o out] <provider>:<model> ...
//
//   local:<repo>:<quant>   download into a throwaway home, run, delete
//   ollama:<name>          a model already pulled into Ollama (never pulled here)
//
//   -f  the first repeat to run (default 1), to resume a stopped run
//   -T  search: run search-tasks.mjs (SKK-261) instead of tasks.mjs
//   -s  a label for the search setup under test (A, B), kept in every row
//   -w  the worktree whose app to run (default: this one); setup A runs the
//       app from a worktree at skink before the typed search tool
//   chatgpt_codex:<model>  copies Skink's ChatGPT sign-in into the throwaway
//       profile (mode 600), deleted with it
//
//   -d  start as an install that had goose's Developer tools before Skink (the
//       shell, file edits): the app then turns Developer mode on, as it did for
//       the maintainer's own install. Without it, a fresh install: consumer mode.
//
// Needs `pnpm install` in ui/ and a goose whose ACP types match this worktree
// (GOOSE_BINARY; defaults to the installed Skink's).
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, appendFileSync, existsSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scoreResult } from './score.mjs';
import { measureRun } from './measure.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const RUN = join(HERE, '../../rendered-check/run.mjs');
const args = process.argv.slice(2);
let repeat = 1;
let firstRep = 1;
let developer = false;
let setup = '';
let appWorktree = null;
let only = null;
let out = join(homedir(), '.skink-dev/model-eval/app');
const specs = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === '-d') developer = true;
  else if (args[i] === '-r') repeat = Number(args[++i]);
  else if (args[i] === '-f') firstRep = Number(args[++i]);
  else if (args[i] === '-t') only = args[++i].split(',');
  else if (args[i] === '-o') out = args[++i];
  else if (args[i] === '-T') process.env.TASK_SET = args[++i];
  else if (args[i] === '-s') setup = args[++i];
  else if (args[i] === '-w') appWorktree = args[++i];
  else specs.push(args[i]);
}
if (!specs.length) {
  console.error(readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\nimport')[0].split('\n').slice(1).join('\n'));
  process.exit(2);
}
const { TASKS } = await import('./task-set.mjs');
const tasks = TASKS.filter((t) => !only || only.includes(t.id));
const GOOSE = process.env.GOOSE_BINARY ?? '/Applications/Skink.app/Contents/Resources/bin/goose';
if (!existsSync(GOOSE)) throw new Error(`no goose at ${GOOSE}; set GOOSE_BINARY`);
const version = execFileSync(GOOSE, ['--version'], { encoding: 'utf8' }).trim();
const stamp = new Date().toISOString().slice(0, 10);

const portFree = (port) => {
  try {
    execFileSync('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN']);
    return false;
  } catch {
    return true;
  }
};
const freePort = () => {
  for (let p = 9280; p < 9380; p++) if (portFree(p)) return p;
  throw new Error('no free CDP port in 9280-9379');
};

function runTask({ task, seed, home, dir }) {
  const taskOut = join(dir, `${task.id}.json`);
  const env = {
    ...process.env,
    HOME: home,
    SEED_CONFIG: seed,
    GOOSE_BINARY: GOOSE,
    PORT: String(freePort()),
    OUT: join(dir, `${task.id}.app`),
    TASK: task.id,
    TASK_OUT: taskOut,
    ...(appWorktree ? { WT: appWorktree } : {}),
  };
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [RUN, join(HERE, 'phase.mjs')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let log = '';
    child.stdout.on('data', (d) => (log += d));
    child.stderr.on('data', (d) => (log += d));
    child.on('exit', (code) => {
      writeFileSync(join(dir, `${task.id}.run.log`), log);
      const root = log.match(/ root (\S+skink-rendered-\S+)/)?.[1];
      if (root) rmSync(root, { recursive: true, force: true });
      if (code !== 0 || !existsSync(taskOut)) {
        resolve({ id: task.id, pass: false, reasons: ['harness-error'], secs: 0, calls: 0 });
        return;
      }
      const result = JSON.parse(readFileSync(taskOut, 'utf8'));
      const score = scoreResult(task, result);
      resolve({
        id: task.id,
        ...score,
        secs: result.secs,
        calls: result.calls.length,
        approvals: result.approvals,
        paneUrl: result.paneUrl,
        answer: result.answer.slice(0, 200).replace(/\s+/g, ' '),
        setup,
        tokens: result.tokens,
        ...measureRun(result),
      });
    });
  });
}

function configFor(provider, model) {
  const lines = [`GOOSE_PROVIDER: ${provider}`, `GOOSE_MODEL: ${model}`];
  if (provider === 'ollama') lines.push(`OLLAMA_HOST: ${process.env.OLLAMA_HOST ?? 'http://localhost:11434'}`);
  // What an earlier goose leaves behind; Skink's first launch reads it (see
  // hadDeveloperToolsBeforeSkink in ui/desktop/src/skink/developerMode.tsx).
  if (developer) lines.push('extensions:', '  developer:', '    enabled: true', '    type: builtin', '    name: developer', '    bundled: true');
  return lines.join('\n') + '\n';
}

const summary = join(out, 'summary.md');
mkdirSync(out, { recursive: true });
if (!existsSync(summary))
  writeFileSync(
    summary,
    `| date | model | ${tasks.map((t) => t.id).join(' | ')} | failures | median secs | goose |\n|---|---|${'---|'.repeat(tasks.length)}---|---|---|\n`
  );

for (const spec of specs) {
  const [provider, ...rest] = spec.split(':');
  const model = rest.join(':');
  const label = (setup ? `${setup}-` : '') + spec.replace(/[/:]/g, '_') + (developer ? '-dev' : '');
  const scratch = mkdtempSync(join(tmpdir(), 'skink-app-eval-'));
  // A throwaway home for every run: goose finds skills in the home folder, and a
  // fresh install's user has none of the maintainer's.
  const home = join(scratch, 'home');
  mkdirSync(home, { recursive: true });
  const seed = join(scratch, 'seed');
  mkdirSync(seed, { recursive: true });
  writeFileSync(join(seed, 'config.yaml'), configFor(provider, model));
  if (provider === 'chatgpt_codex') {
    const signIn = join(homedir(), 'Library/Application Support/Skink/goose/config/chatgpt_codex/tokens.json');
    mkdirSync(join(seed, 'chatgpt_codex'), { recursive: true });
    execFileSync('install', ['-m', '600', signIn, join(seed, 'chatgpt_codex/tokens.json')]);
  }
  console.log(`### ${spec} ${new Date().toISOString()}`);
  try {
    if (provider === 'local') {
      execFileSync(GOOSE, ['local-models', 'download', model], {
        env: { HOME: home, PATH: process.env.PATH, GOOSE_PATH_ROOT: join(scratch, 'dl'), GOOSE_DISABLE_KEYRING: '1' },
        stdio: ['ignore', 'ignore', 'inherit'],
      });
    }
    const rows = [];
    for (let r = firstRep; r <= repeat; r++) {
      const dir = join(out, `${stamp}-${label}`, `r${r}`);
      mkdirSync(dir, { recursive: true });
      for (const task of tasks) {
        const row = await runTask({ task, seed, home, dir });
        rows.push(row);
        console.log(`${label}/r${r} ${row.id}: ${row.pass ? 'PASS' : `fail (${row.reasons.join(', ')})`} ${row.secs}s`);
        appendFileSync(join(dir, 'score.jsonl'), JSON.stringify(row) + '\n');
      }
    }
    const passes = tasks.map((t) => `${rows.filter((x) => x.id === t.id && x.pass).length}/${repeat}`);
    const counts = {};
    for (const reason of rows.flatMap((x) => x.reasons)) counts[reason] = (counts[reason] ?? 0) + 1;
    const failures = Object.entries(counts)
      .sort((a, b) => b[1] - a[1])
      .map(([k, v]) => `${k} ×${v}`)
      .join(', ');
    const secs = rows.map((x) => x.secs).sort((a, b) => a - b);
    appendFileSync(
      summary,
      `| ${stamp} | ${setup ? `${setup} ` : ''}${spec}${developer ? ' (developer)' : ''} | ${passes.join(' | ')} | ${failures || '-'} | ${secs[Math.floor(secs.length / 2)]} | ${version} |\n`
    );
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
console.log(`Results: ${summary}`);
