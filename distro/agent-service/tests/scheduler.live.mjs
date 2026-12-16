#!/usr/bin/env node
// Live check, with a real model: a scheduled job runs in the shared agent
// service while no client is connected. Run under env -i with:
//   SKINK_LIVE_CODEX_TOKENS=<tokens.json> node distro/agent-service/tests/scheduler.live.mjs
// The tokens are copied into a throwaway GOOSE_PATH_ROOT and deleted after.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { ensureAgentService } from '../index.mjs';

const SKINKD_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'skinkd.mjs');
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const RECIPE = `version: 1.0.0
title: Scheduled check
description: A scheduled turn with nobody connected
prompt: "This turn was started by a timer. Reply with exactly: scheduled-check-ran"
`;

function scheduledRuns(root) {
  const db = path.join(root, 'data', 'sessions', 'sessions.db');
  if (!fs.existsSync(db)) return [];
  const out = execFileSync('sqlite3', [
    db,
    "select s.id, s.session_type, m.content_json from sessions s join messages m on m.session_id = s.id where m.role = 'assistant' and s.session_type = 'scheduled'",
  ]).toString();
  return out.split('\n').filter(Boolean);
}

async function main() {
  const tokens = process.env.SKINK_LIVE_CODEX_TOKENS;
  assert.ok(tokens, 'set SKINK_LIVE_CODEX_TOKENS to a Codex tokens.json');
  const goose = process.env.GOOSE_BINARY;
  assert.ok(goose, 'set GOOSE_BINARY');

  const discoveryDir = fs.mkdtempSync(path.join(os.tmpdir(), 'skk299-sched-discovery-'));
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'skk299-sched-root-'));
  fs.mkdirSync(path.join(root, 'config', 'chatgpt_codex'), { recursive: true });
  fs.writeFileSync(
    path.join(root, 'config', 'config.yaml'),
    'GOOSE_PROVIDER: chatgpt_codex\nGOOSE_MODEL: gpt-6.2-sol\nGOOSE_MODE: auto\nGOOSE_TELEMETRY_ENABLED: false\nextensions: {}\n'
  );
  const tokensCopy = path.join(root, 'config', 'chatgpt_codex', 'tokens.json');
  fs.copyFileSync(tokens, tokensCopy);
  fs.chmodSync(tokensCopy, 0o600);
  const recipe = path.join(root, 'check.yaml');
  fs.writeFileSync(recipe, RECIPE);
  const env = { ...process.env, GOOSE_PATH_ROOT: root, GOOSE_DISABLE_KEYRING: '1' };

  let supervisorPid = null;
  try {
    execFileSync(goose, ['schedule', 'add', '--schedule-id', 'skk299-check', '--cron', '* * * * *', '--recipe-source', recipe], {
      env,
      stdio: 'inherit',
    });

    const service = await ensureAgentService({ discoveryDir, goosePathRoot: root, env: { GOOSE_DISABLE_KEYRING: '1' } });
    supervisorPid = service.pid;
    console.log('service up; no client connects from here on');

    const t0 = Date.now();
    let runs = [];
    while (Date.now() - t0 < 150_000) {
      runs = scheduledRuns(root);
      if (runs.some((row) => row.includes('scheduled-check-ran'))) break;
      await delay(5000);
    }
    console.log(`after ${Math.round((Date.now() - t0) / 1000)} s: ${runs.length} scheduled reply row(s)`);
    for (const row of runs) console.log(`  ${row.slice(0, 240)}`);
    assert.ok(runs.some((row) => row.includes('scheduled-check-ran')), 'a scheduled turn ran with no client connected');
    console.log('\nOK: the scheduled job ran in the shared service with nobody connected');
  } finally {
    fs.rmSync(tokensCopy, { force: true });
    if (supervisorPid) {
      try {
        execFileSync(process.execPath, [SKINKD_PATH, 'stop'], {
          env: { ...process.env, SKINK_AGENT_SERVICE_DIR: discoveryDir },
          stdio: 'ignore',
        });
      } catch {
        try {
          process.kill(supervisorPid, 'SIGTERM');
        } catch {}
      }
      await delay(1500);
    }
    for (const dir of [discoveryDir, root]) fs.rmSync(dir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
