#!/usr/bin/env node
// Two clients share one agent service, each with its own sessions, and both
// resume their sessions with session/load after goose crashes. Run with:
//   node distro/agent-service/tests/resume.test.mjs
// Uses throwaway directories only, and needs no model.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { ensureAgentService } from '../index.mjs';
import { readDiscoveryFile } from '../lib/discovery.mjs';

const SKINKD_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'skinkd.mjs');
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// The global WebSocket has no per-connection certificate pinning; the pinned
// /status check in supervisor.test.mjs covers trust. This process only talks
// to a server it just started.
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';

async function connect(acpUrl, name) {
  const ws = new WebSocket(acpUrl);
  let nextId = 1;
  const pending = new Map();
  ws.addEventListener('message', (event) => {
    const msg = JSON.parse(event.data.toString());
    if (msg.id !== undefined && pending.has(msg.id) && !msg.method) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(`${name}: ${JSON.stringify(msg.error)}`));
      else resolve(msg.result);
    }
  });
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });
  const call = (method, params) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
    });
  await call('initialize', { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name, version: '0' } });
  return { call, close: () => ws.close() };
}

async function waitForNewGoose(discoveryDir, oldGoosePid, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const data = await readDiscoveryFile(discoveryDir);
    if (data && data.goosePid !== oldGoosePid) {
      return ensureAgentService({ discoveryDir, waitTimeoutMs: 5000, startTimeoutMs: 5000 });
    }
    if (Date.now() > deadline) throw new Error('goose was not respawned in time');
    await delay(200);
  }
}

async function main() {
  const discoveryDir = fs.mkdtempSync(path.join(os.tmpdir(), 'skk299-resume-discovery-'));
  const goosePathRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'skk299-resume-root-'));
  const cwdA = fs.mkdtempSync(path.join(os.tmpdir(), 'skk299-resume-cwd-a-'));
  const cwdB = fs.mkdtempSync(path.join(os.tmpdir(), 'skk299-resume-cwd-b-'));
  const env = {
    GOOSE_DISABLE_KEYRING: '1',
    GOOSE_PROVIDER: 'openai',
    GOOSE_MODEL: 'gpt-4o-mini',
    OPENAI_API_KEY: 'sk-test-fake-key-not-real',
    OPENAI_HOST: 'http://127.0.0.1:9',
  };
  let supervisorPid = null;
  try {
    if (process.env.SKINK_BINARY) {
      execFileSync(process.env.SKINK_BINARY, ['start'], {
        env: {
          ...process.env,
          ...env,
          SKINK_AGENT_SERVICE_DIR: discoveryDir,
          SKINK_AGENT_SERVICE_GOOSE_PATH_ROOT: goosePathRoot,
        },
      });
      supervisorPid = (await readDiscoveryFile(discoveryDir)).pid;
    }
    const first = await ensureAgentService({ discoveryDir, goosePathRoot, env });
    if (supervisorPid) assert.equal(first.pid, supervisorPid, 'Node reuses the Rust supervisor');
    supervisorPid = first.pid;

    console.log('--- 1. two clients at once, each with its own session ---');
    const app = await connect(first.acpUrl, 'skink-app');
    const firefox = await connect(first.acpUrl, 'firefox-stand-in');
    const [a, b] = await Promise.all([
      app.call('session/new', { cwd: cwdA, mcpServers: [] }),
      firefox.call('session/new', { cwd: cwdB, mcpServers: [] }),
    ]);
    assert.ok(a.sessionId && b.sessionId);
    assert.notEqual(a.sessionId, b.sessionId, 'each client must get its own session');
    // session/list only shows sessions with messages. The turn itself fails
    // at the closed provider port; the user's message is still stored.
    const say = (client, sessionId, text) =>
      client.call('session/prompt', { sessionId, prompt: [{ type: 'text', text }] }).catch(() => {});
    await Promise.all([say(app, a.sessionId, 'from the app'), say(firefox, b.sessionId, 'from firefox')]);
    const listed = await firefox.call('session/list', {});
    const ids = (listed.sessions ?? []).map((s) => s.sessionId);
    assert.ok(ids.includes(a.sessionId) && ids.includes(b.sessionId), `session/list shows both: ${ids}`);
    console.log(`OK: sessions ${a.sessionId} and ${b.sessionId}, both in one session store`);

    console.log('--- 2. goose crashes; both clients reconnect and session/load their sessions ---');
    const before = await readDiscoveryFile(discoveryDir);
    process.kill(before.goosePid, 'SIGKILL');
    app.close();
    firefox.close();
    const after = await waitForNewGoose(discoveryDir, before.goosePid, 30000);
    assert.equal(after.pid, supervisorPid, 'the same supervisor restarts goose');
    // Clients that only retry the address they already have (the desktop
    // app's reconnect) must find the service there again.
    assert.equal(after.acpUrl, first.acpUrl, 'goose comes back on the same address and token');
    assert.equal(after.certFingerprint, first.certFingerprint, 'and the same certificate');

    const app2 = await connect(first.acpUrl, 'skink-app');
    const firefox2 = await connect(first.acpUrl, 'firefox-stand-in');
    await app2.call('session/load', { sessionId: a.sessionId, cwd: cwdA, mcpServers: [] });
    await firefox2.call('session/load', { sessionId: b.sessionId, cwd: cwdB, mcpServers: [] });
    app2.close();
    firefox2.close();
    console.log('OK: both clients reconnected to the old address and loaded their sessions');

    console.log('--- 3. a wrong token is refused ---');
    const wrong = new URL(first.acpUrl);
    wrong.searchParams.set('token', 'not-the-secret');
    await assert.rejects(connect(wrong.toString(), 'intruder'), 'a wrong token must be refused');
    console.log('OK: a wrong token is refused');

    console.log('\nALL TESTS PASSED');
  } finally {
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
    for (const dir of [discoveryDir, goosePathRoot, cwdA, cwdB]) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
