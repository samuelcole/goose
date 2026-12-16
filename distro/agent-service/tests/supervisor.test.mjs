#!/usr/bin/env node
// Scripted acceptance check for the SKK-299 service supervisor. Run with:
//   node distro/agent-service/tests/supervisor.test.mjs
// Every run uses a throwaway discovery dir and GOOSE_PATH_ROOT (mktemp -d);
// it never touches ~/Library/Application Support/Skink or ~/.config/goose.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  ensureAgentService,
  resolveDiscoveryDir,
  resolveGoosePathRoot,
  supervisorSpawnEnv,
} from '../index.mjs';
import { readDiscoveryFile } from '../lib/discovery.mjs';
import { pinnedStatusCheck } from '../lib/pinnedHttp.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SKINKD_PATH = path.join(__dirname, '..', 'skinkd.mjs');

function mktemp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function statusUrlFromAcpUrl(acpUrl) {
  const url = new URL(acpUrl);
  return `https://${url.hostname}:${url.port}/status`;
}

async function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isPidAliveForTest(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitUntil(predicate, { timeoutMs, intervalMs = 150, description }) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await predicate();
    if (value) return value;
    if (Date.now() > deadline) {
      throw new Error(`timed out waiting for: ${description ?? 'condition'}`);
    }
    await delay(intervalMs);
  }
}

async function stopSupervisor(supervisorPid, discoveryDir, goosePathRoot) {
  try {
    execFileSync(process.execPath, [SKINKD_PATH, 'stop'], {
      env: {
        ...process.env,
        SKINK_AGENT_SERVICE_DIR: discoveryDir,
        SKINK_AGENT_SERVICE_GOOSE_PATH_ROOT: goosePathRoot,
      },
      stdio: 'ignore',
    });
  } catch {
    // fall through to a direct kill below
  }
  if (supervisorPid && isPidAliveForTest(supervisorPid)) {
    try {
      process.kill(supervisorPid, 'SIGTERM');
    } catch {
      // already gone
    }
  }
  // Give it a moment to clean up its goose child, then make sure nothing
  // from this test run is left behind.
  await delay(1500);
}

async function test1_ensureStartsAndPublishesDiscovery(discoveryDir, goosePathRoot) {
  console.log('\n--- 1. ensureAgentService starts a reachable, pinned instance ---');
  const result = await ensureAgentService({
    discoveryDir,
    goosePathRoot,
    // A syntactically valid but fake provider so session/new can resolve a
    // model (test 4 needs that to get past session creation); the actual
    // API key is never real and the call to it is expected to fail.
    env: {
      GOOSE_DISABLE_KEYRING: '1',
      GOOSE_PROVIDER: 'openai',
      GOOSE_MODEL: 'gpt-4o-mini',
      OPENAI_API_KEY: 'sk-test-fake-key-not-real',
      // A closed local port: the turn fails fast and nothing leaves the machine.
      OPENAI_HOST: 'http://127.0.0.1:9',
    },
  });

  assert.ok(result.acpUrl.startsWith('wss://127.0.0.1:'), `unexpected acpUrl: ${result.acpUrl}`);
  assert.ok(result.secret && result.secret.length > 0, 'secret must be non-empty');
  assert.ok(result.certFingerprint && result.certFingerprint.includes(':'), 'certFingerprint must look like a hex fingerprint');
  assert.ok(Number.isInteger(result.pid), 'pid must be an integer');

  const discoveryFile = path.join(discoveryDir, 'agent-service.json');
  assert.ok(fs.existsSync(discoveryFile), 'discovery file must exist');
  const mode = fs.statSync(discoveryFile).mode & 0o777;
  assert.equal(mode, 0o600, `discovery file mode must be 0600, got ${mode.toString(8)}`);

  const onDisk = await readDiscoveryFile(discoveryDir);
  assert.equal(onDisk.pid, result.pid, 'discovery file pid must match returned pid');
  assert.equal(onDisk.acpUrl, result.acpUrl);

  const probe = await pinnedStatusCheck(statusUrlFromAcpUrl(result.acpUrl), result.certFingerprint);
  assert.ok(probe.ok, `pinned /status probe must succeed: ${JSON.stringify(probe)}`);

  console.log('OK: discovery file published, mode 0600, /status reachable and fingerprint-pinned');
  return { result, onDisk };
}

async function test2_concurrentCallsDoNotDuplicate(discoveryDir, goosePathRoot, firstPid) {
  console.log('\n--- 2. concurrent ensureAgentService calls do not start a second instance ---');

  const [a, b] = await Promise.all([
    ensureAgentService({ discoveryDir, goosePathRoot, env: { GOOSE_DISABLE_KEYRING: '1' } }),
    ensureAgentService({ discoveryDir, goosePathRoot, env: { GOOSE_DISABLE_KEYRING: '1' } }),
  ]);

  assert.equal(a.pid, firstPid, 'first concurrent call must return the existing supervisor pid');
  assert.equal(b.pid, firstPid, 'second concurrent call must return the existing supervisor pid');
  assert.equal(a.acpUrl, b.acpUrl, 'both calls must point at the same acpUrl');

  console.log(`OK: both concurrent calls returned the same supervisor pid ${firstPid}`);
}

async function test3_crashedGooseChildIsRespawned(discoveryDir, _goosePathRoot, before) {
  console.log('\n--- 3. killing the goose child gets it respawned with a fresh discovery file ---');

  const beforeGoosePid = before.onDisk.goosePid;
  assert.ok(isPidAliveForTest(beforeGoosePid), 'goosePid must be alive before the crash');

  process.kill(beforeGoosePid, 'SIGKILL');
  console.log(`sent SIGKILL to goosePid ${beforeGoosePid}`);

  const RESPAWN_TIMEOUT_MS = 20000; // goose serve startup is normally sub-second; generous margin for a loaded machine.
  const after = await waitUntil(
    async () => {
      const data = await readDiscoveryFile(discoveryDir);
      if (!data) return null;
      if (data.goosePid === beforeGoosePid) return null; // not rewritten yet
      if (!isPidAliveForTest(data.goosePid)) return null;
      const probe = await pinnedStatusCheck(statusUrlFromAcpUrl(data.acpUrl), data.certFingerprint);
      if (!probe.ok) return null;
      return data;
    },
    { timeoutMs: RESPAWN_TIMEOUT_MS, description: 'discovery file rewritten with a new, reachable goosePid' }
  );

  assert.notEqual(after.goosePid, beforeGoosePid, 'goosePid must change after a crash');
  assert.equal(after.pid, before.onDisk.pid, 'supervisor pid must not change across a child respawn');

  console.log(`OK: respawned within ${RESPAWN_TIMEOUT_MS}ms bound; goosePid ${beforeGoosePid} -> ${after.goosePid}`);
  return after;
}

async function test4_acpRoundTrip(discoveryData) {
  console.log('\n--- 4. a plain ACP initialize -> session/new -> session/prompt round trip ---');

  // The service's own TLS trust model is trust-on-first-use pinning against
  // the fingerprint recorded from the child's stdout (see pinnedHttp.mjs);
  // that is already exercised in test 1 and 3 above via pinnedStatusCheck.
  // The global WebSocket API gives no per-connection way to pin a
  // certificate, so this step alone relaxes Node's TLS verification
  // process-wide; that is fine in this throwaway test process talking only
  // to a server we just started ourselves, and is not how production code
  // establishes trust.
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';

  const ws = new WebSocket(discoveryData.acpUrl);
  let nextId = 1;
  const pending = new Map();
  const updates = [];

  ws.addEventListener('message', (event) => {
    const msg = JSON.parse(event.data.toString());
    if (msg.id !== undefined && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(JSON.stringify(msg.error)));
      else resolve(msg.result);
    } else if (msg.method === 'session/update') {
      updates.push(msg.params);
    }
  });

  function call(method, params) {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
    });
  }

  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });

  const init = await call('initialize', { protocolVersion: 1, clientCapabilities: {} });
  assert.equal(init.protocolVersion, 1, 'initialize must echo back a protocol version');

  const session = await call('session/new', { cwd: os.tmpdir(), mcpServers: [] });
  assert.ok(session.sessionId, 'session/new must return a sessionId');

  // No provider is configured in this throwaway GOOSE_PATH_ROOT, so the
  // turn itself is expected to fail once it reaches the model — that is
  // enough to prove the ACP wiring (ws connect, auth token, session
  // lifecycle, streamed session/update) without needing a live model reply.
  let promptError = null;
  try {
    await call('session/prompt', {
      sessionId: session.sessionId,
      prompt: [{ type: 'text', text: 'say hi' }],
    });
  } catch (err) {
    promptError = err;
  }

  assert.ok(promptError, 'session/prompt must reach the turn (and fail there, with no provider configured)');
  assert.ok(updates.length > 0, 'the turn must stream at least one session/update before failing');

  ws.close();
  console.log(
    `OK: initialize + session/new succeeded, session/prompt streamed ${updates.length} update(s) ` +
      `before failing on turn execution as expected: ${promptError.message.slice(0, 200)}`
  );
}

function test0_supervisorEnvUnderElectron() {
  console.log('--- 0. the supervisor runs as Node even when started from Electron ---');
  const base = { PATH: '/usr/bin' };
  const underElectron = supervisorSpawnEnv(base, { electron: '45.4.1' }, '/d', '/g', {});
  assert.equal(underElectron.ELECTRON_RUN_AS_NODE, '1');
  const underNode = supervisorSpawnEnv(base, {}, '/d', '/g', {});
  assert.equal(underNode.ELECTRON_RUN_AS_NODE, undefined);
  assert.equal(underNode.SKINK_AGENT_SERVICE_DIR, '/d');
  assert.equal(underNode.SKINK_AGENT_SERVICE_GOOSE_PATH_ROOT, '/g');
  const withExtra = supervisorSpawnEnv(base, {}, '/d', '/g', { env: { PATH: '/login/bin' } });
  assert.equal(withExtra.PATH, '/login/bin');
  console.log('OK: ELECTRON_RUN_AS_NODE set only under Electron; caller env applied');
}

async function main() {
  test0_supervisorEnvUnderElectron();
  // This unit's checks talk to goose over plain ACP/HTTP, not through the
  // desktop app's typed client, so stock Homebrew goose is enough (see the
  // brief); set it if the environment hasn't already picked a goose build.
  if (!process.env.GOOSE_BINARY) {
    process.env.GOOSE_BINARY = '/opt/homebrew/bin/goose';
  }

  const discoveryDir = mktemp('skk299-discovery-');
  const goosePathRoot = mktemp('skk299-goose-path-root-');
  console.log('discoveryDir:', discoveryDir);
  console.log('goosePathRoot:', goosePathRoot);
  console.log('GOOSE_BINARY:', process.env.GOOSE_BINARY);

  assert.notEqual(discoveryDir, resolveDiscoveryDir(), 'sanity: must not resolve to the real discovery dir');
  assert.notEqual(goosePathRoot, resolveGoosePathRoot(), 'sanity: must not resolve to the real goose path root');

  let supervisorPid = null;
  try {
    const before = await test1_ensureStartsAndPublishesDiscovery(discoveryDir, goosePathRoot);
    supervisorPid = before.result.pid;

    await test2_concurrentCallsDoNotDuplicate(discoveryDir, goosePathRoot, supervisorPid);

    const after = await test3_crashedGooseChildIsRespawned(discoveryDir, goosePathRoot, before);

    await test4_acpRoundTrip(after);

    console.log('\nALL TESTS PASSED');
  } finally {
    await stopSupervisor(supervisorPid, discoveryDir, goosePathRoot);
    fs.rmSync(discoveryDir, { recursive: true, force: true });
    fs.rmSync(goosePathRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('\nTEST FAILED:', err);
  process.exitCode = 1;
});
