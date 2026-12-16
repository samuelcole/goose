#!/usr/bin/env node
// Checks that one discovery directory never gets two supervisors, and that a
// caller neither starts a second one beside a live one nor waits forever on
// one that is gone. Run with:
//   GOOSE_BINARY=<goose> node distro/agent-service/tests/races.test.mjs
// RACES_ONLY=<n> runs one check. Uses throwaway directories only.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { ensureAgentService } from '../index.mjs';
import { readDiscoveryFile, writeDiscoveryFileAtomic } from '../lib/discovery.mjs';
import { withExclusiveLock } from '../lib/lock.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SKINKD_PATH = path.join(__dirname, '..', 'skinkd.mjs');
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const mktemp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const callersLock = (dir) => path.join(dir, 'agent-service.lock');
const supervisorLock = (dir) => path.join(dir, 'agent-service.supervisor.lock');
const ENV = { GOOSE_DISABLE_KEYRING: '1', OPENAI_HOST: 'http://127.0.0.1:9' };

// Another process holding a lock file the way the service does (macOS
// O_EXLOCK), written out here so the check doesn't depend on the code under
// test.
async function holdLock(lockPath) {
  fs.mkdirSync(path.dirname(lockPath), { recursive: true });
  const script =
    "const fs = require('fs'); const c = fs.constants;" +
    `fs.openSync(${JSON.stringify(lockPath)}, c.O_RDWR | c.O_CREAT | 0x20 | c.O_NONBLOCK, 0o600);` +
    "console.log('held'); setInterval(() => {}, 1000);";
  const child = spawn(process.execPath, ['-e', script], { stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise((resolve, reject) => {
    child.stdout.once('data', resolve);
    child.once('exit', (code) => reject(new Error(`lock holder exited with ${code}`)));
  });
  return child;
}

async function closedPort() {
  const server = net.createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

function deadPid() {
  for (let pid = 99999; pid > 50000; pid -= 1) {
    try {
      process.kill(pid, 0);
    } catch (err) {
      if (err.code === 'ESRCH') return pid;
    }
  }
  throw new Error('no free pid found');
}

// What a live supervisor leaves between goose exiting and the next goose
// being ready.
async function writeRestartingDiscovery(discoveryDir, supervisorPid) {
  await writeDiscoveryFileAtomic(discoveryDir, {
    acpUrl: `wss://127.0.0.1:${await closedPort()}/acp?token=stand-in`,
    secret: 'stand-in',
    certFingerprint: 'AA:BB',
    pid: supervisorPid,
    goosePid: deadPid(),
    startedAt: new Date().toISOString(),
  });
}

// Supervisors started for this discovery directory, found by the environment
// ensureAgentService gives them.
function supervisorsFor(discoveryDir) {
  const out = execFileSync('ps', ['-A', '-E', '-ww', '-o', 'pid=,command='], { encoding: 'utf8' });
  return out
    .split('\n')
    .filter((line) => line.includes(SKINKD_PATH) && line.includes(`SKINK_AGENT_SERVICE_DIR=${discoveryDir} `))
    .map((line) => Number(line.trim().split(/\s+/)[0]));
}

async function stopSupervisors(discoveryDir) {
  for (const pid of supervisorsFor(discoveryDir)) {
    try {
      process.kill(pid, 'SIGTERM');
    } catch {}
  }
  const deadline = Date.now() + 10000;
  while (supervisorsFor(discoveryDir).length && Date.now() < deadline) await delay(200);
}

async function test1_callersLock() {
  const dir = mktemp('skk299-lock-');
  let holder;
  try {
    let holders = 0;
    let maxHolders = 0;
    const hold = async () => {
      holders += 1;
      maxHolders = Math.max(maxHolders, holders);
      await delay(300);
      holders -= 1;
    };
    const outcomes = await Promise.all(Array.from({ length: 10 }, () => withExclusiveLock(dir, hold)));
    assert.equal(maxHolders, 1, 'two callers held the lock at the same time');
    assert.equal(outcomes.filter((o) => o.acquired).length, 1);

    holder = await holdLock(callersLock(dir));
    assert.equal((await withExclusiveLock(dir, hold)).acquired, false, 'took a lock another process holds');
    holder.kill('SIGKILL');
    await new Promise((resolve) => holder.once('exit', resolve));
    assert.equal((await withExclusiveLock(dir, hold)).acquired, true, 'a dead holder kept the lock');
    console.log('test1 OK: one holder at a time, and a dead holder releases the lock');
  } finally {
    holder?.kill('SIGKILL');
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function test2_waitsForRestartingSupervisor() {
  const dir = mktemp('skk299-gap-');
  const discoveryDir = path.join(dir, 'discovery');
  let standIn;
  try {
    standIn = await holdLock(supervisorLock(discoveryDir));
    await writeRestartingDiscovery(discoveryDir, standIn.pid);
    await assert.rejects(
      ensureAgentService({ discoveryDir, goosePathRoot: path.join(dir, 'goose'), waitTimeoutMs: 2000, startTimeoutMs: 2000, env: ENV }),
      /timed out/
    );
    assert.deepEqual(supervisorsFor(discoveryDir), [], 'a second supervisor was started');
    console.log('test2 OK: a caller waits for a supervisor that is restarting goose');
  } finally {
    await stopSupervisors(discoveryDir);
    standIn?.kill('SIGKILL');
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function test3_secondSupervisorExits() {
  const dir = mktemp('skk299-second-');
  const discoveryDir = path.join(dir, 'discovery');
  let standIn;
  let second;
  try {
    // A supervisor that hasn't published a discovery file yet.
    standIn = await holdLock(supervisorLock(discoveryDir));
    await assert.rejects(
      ensureAgentService({ discoveryDir, goosePathRoot: path.join(dir, 'goose'), waitTimeoutMs: 2000, startTimeoutMs: 2000, env: ENV }),
      /timed out/
    );
    assert.deepEqual(supervisorsFor(discoveryDir), [], 'a caller started a supervisor beside a starting one');

    second = spawn(process.execPath, [SKINKD_PATH, 'run'], {
      stdio: 'ignore',
      env: {
        ...process.env,
        SKINK_AGENT_SERVICE_DIR: discoveryDir,
        SKINK_AGENT_SERVICE_GOOSE_PATH_ROOT: path.join(dir, 'goose'),
      },
    });
    const exited = await Promise.race([
      new Promise((resolve) => second.once('exit', () => resolve(true))),
      delay(5000).then(() => false),
    ]);
    assert.ok(exited, 'a second supervisor kept running beside a live one');
    assert.equal(await readDiscoveryFile(discoveryDir), null, 'the second supervisor published itself');
    console.log('test3 OK: a supervisor that has not published yet still keeps out a second');
  } finally {
    if (second && second.exitCode === null) second.kill('SIGKILL');
    await stopSupervisors(discoveryDir);
    standIn?.kill('SIGKILL');
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function test4_slowFirstStart() {
  const dir = mktemp('skk299-slow-');
  const discoveryDir = path.join(dir, 'discovery');
  const slowGoose = path.join(dir, 'slow-goose');
  fs.writeFileSync(slowGoose, `#!/bin/sh\nsleep 4\nexec ${JSON.stringify(process.env.GOOSE_BINARY)} "$@"\n`, { mode: 0o755 });
  const opts = {
    discoveryDir,
    // Not created yet: the supervisor must create it.
    goosePathRoot: path.join(dir, 'not-yet', 'goose'),
    waitTimeoutMs: 2000,
    env: { ...ENV, GOOSE_BINARY: slowGoose },
  };
  let most = 0;
  const sampler = setInterval(() => {
    most = Math.max(most, supervisorsFor(discoveryDir).length);
  }, 200);
  try {
    await assert.rejects(ensureAgentService({ ...opts, startTimeoutMs: 1500 }), /timed out/);
    const service = await ensureAgentService({ ...opts, startTimeoutMs: 40000 });
    clearInterval(sampler);
    assert.ok(most <= 1, `${most} supervisors ran at once`);
    assert.deepEqual(supervisorsFor(discoveryDir), [service.pid]);
    console.log('test4 OK: a slow first start gets one supervisor, and it creates the data root');
  } finally {
    clearInterval(sampler);
    await stopSupervisors(discoveryDir);
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function test5_supervisorGoneWhileWaiting() {
  const dir = mktemp('skk299-gone-');
  const discoveryDir = path.join(dir, 'discovery');
  let standIn;
  try {
    standIn = await holdLock(supervisorLock(discoveryDir));
    await writeRestartingDiscovery(discoveryDir, standIn.pid);
    const pending = ensureAgentService({
      discoveryDir,
      goosePathRoot: path.join(dir, 'goose'),
      waitTimeoutMs: 2000,
      startTimeoutMs: 40000,
      env: ENV,
    });
    await delay(1500);
    // The supervisor stops (or gives up) while the caller waits on it.
    standIn.kill('SIGKILL');
    const service = await pending;
    assert.notEqual(service.pid, standIn.pid);
    assert.deepEqual(supervisorsFor(discoveryDir), [service.pid]);
    console.log('test5 OK: a caller starts a new supervisor when the one it waited on exits');
  } finally {
    await stopSupervisors(discoveryDir);
    standIn?.kill('SIGKILL');
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function test6_supervisorGivesUp() {
  const dir = mktemp('skk299-giveup-');
  const discoveryDir = path.join(dir, 'discovery');
  let supervisor;
  try {
    supervisor = spawn(process.execPath, [SKINKD_PATH, 'run'], {
      stdio: 'ignore',
      env: {
        ...process.env,
        GOOSE_BINARY: path.join(dir, 'no-such-goose'),
        SKINK_AGENT_SERVICE_DIR: discoveryDir,
        SKINK_AGENT_SERVICE_GOOSE_PATH_ROOT: path.join(dir, 'goose'),
      },
    });
    const code = await Promise.race([
      new Promise((resolve) => supervisor.once('exit', (c) => resolve(c))),
      delay(60000).then(() => 'still running'),
    ]);
    assert.equal(code, 1, 'a supervisor that cannot start goose kept running');
    const holder = await holdLock(supervisorLock(discoveryDir));
    holder.kill('SIGKILL');
    console.log('test6 OK: a supervisor that cannot start goose gives up and frees its lock');
  } finally {
    if (supervisor && supervisor.exitCode === null) supervisor.kill('SIGKILL');
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const tests = [
  test1_callersLock,
  test2_waitsForRestartingSupervisor,
  test3_secondSupervisorExits,
  test4_slowFirstStart,
  test5_supervisorGoneWhileWaiting,
  test6_supervisorGivesUp,
];
const only = Number(process.env.RACES_ONLY);
for (const [index, test] of tests.entries()) {
  if (!only || only === index + 1) await test();
}
console.log('race checks passed');
