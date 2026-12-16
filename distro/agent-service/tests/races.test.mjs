#!/usr/bin/env node
// Checks that a second supervisor never starts while one is alive: not
// through a lock caught between being created and being written, and not
// while the live supervisor is restarting goose. Run with:
//   GOOSE_BINARY=<goose> node distro/agent-service/tests/races.test.mjs
// Uses throwaway directories only.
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

// A stand-in for a live supervisor: a process whose command line names
// skinkd.mjs, as the real one's does.
function startStandInSupervisor(dir) {
  const script = path.join(dir, 'skinkd.mjs');
  fs.writeFileSync(script, 'setInterval(() => {}, 1000);\n');
  const child = spawn(process.execPath, [script, 'run'], { stdio: 'ignore' });
  return child;
}

// The discovery file as a live supervisor leaves it between goose exiting
// and the next goose being ready: its own pid, a dead goose pid.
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

// Supervisors started for this discovery directory, found by the
// environment ensureAgentService gives them (ps shows it for our own user).
function supervisorsFor(discoveryDir) {
  const out = execFileSync('ps', ['-A', '-E', '-ww', '-o', 'pid=,command='], { encoding: 'utf8' });
  return out
    .split('\n')
    .filter((line) => line.includes(SKINKD_PATH) && line.includes(`SKINK_AGENT_SERVICE_DIR=${discoveryDir} `))
    .map((line) => Number(line.trim().split(/\s+/)[0]));
}

async function test1_lockIsNeverHeldTwice() {
  const discoveryDir = mktemp('skk299-lock-');
  const realOpen = fs.promises.open;
  // Hold every open() a moment after it returns, so a second caller can
  // look at the lock between its creation and its contents being written.
  fs.promises.open = async (...args) => {
    const handle = await realOpen(...args);
    await delay(300);
    return handle;
  };
  let holders = 0;
  let maxHolders = 0;
  const hold = async () => {
    holders += 1;
    maxHolders = Math.max(maxHolders, holders);
    await delay(500);
    holders -= 1;
  };
  try {
    const first = withExclusiveLock(discoveryDir, hold);
    await delay(50);
    const outcomes = await Promise.all([first, withExclusiveLock(discoveryDir, hold)]);
    assert.equal(maxHolders, 1, 'two callers held the lock at the same time');
    assert.equal(outcomes.filter((o) => o.acquired).length, 1);
    console.log('test1 OK: a lock being written is not taken as stale');
  } finally {
    fs.promises.open = realOpen;
    fs.rmSync(discoveryDir, { recursive: true, force: true });
  }
}

async function test2_callerWaitsForRestartingSupervisor() {
  const dir = mktemp('skk299-gap-');
  const discoveryDir = path.join(dir, 'discovery');
  const goosePathRoot = path.join(dir, 'goose');
  const standIn = startStandInSupervisor(dir);
  try {
    await delay(300);
    await writeRestartingDiscovery(discoveryDir, standIn.pid);
    await assert.rejects(
      ensureAgentService({
        discoveryDir,
        goosePathRoot,
        waitTimeoutMs: 2000,
        startTimeoutMs: 2000,
        env: { GOOSE_DISABLE_KEYRING: '1', OPENAI_HOST: 'http://127.0.0.1:9' },
      }),
      /timed out/
    );
    assert.deepEqual(supervisorsFor(discoveryDir), [], 'a second supervisor was started');
    const data = await readDiscoveryFile(discoveryDir);
    assert.equal(data?.pid, standIn.pid, 'a second supervisor took over the discovery file');
    console.log('test2 OK: a caller waits for a restarting supervisor instead of starting another');
  } finally {
    for (const pid of supervisorsFor(discoveryDir)) {
      try {
        process.kill(pid, 'SIGTERM');
      } catch {}
    }
    await delay(1500);
    standIn.kill('SIGKILL');
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function test3_supervisorExitsWhenAnotherIsAlive() {
  const dir = mktemp('skk299-second-');
  const discoveryDir = path.join(dir, 'discovery');
  const standIn = startStandInSupervisor(dir);
  let second;
  try {
    await delay(300);
    await writeRestartingDiscovery(discoveryDir, standIn.pid);
    const before = fs.readFileSync(path.join(discoveryDir, 'agent-service.json'), 'utf8');
    second = spawn(process.execPath, [SKINKD_PATH, 'run'], {
      stdio: 'ignore',
      env: {
        ...process.env,
        GOOSE_BINARY: '/usr/bin/false',
        SKINK_AGENT_SERVICE_DIR: discoveryDir,
        SKINK_AGENT_SERVICE_GOOSE_PATH_ROOT: path.join(dir, 'goose'),
      },
    });
    const exited = await Promise.race([
      new Promise((resolve) => second.once('exit', () => resolve(true))),
      delay(5000).then(() => false),
    ]);
    assert.ok(exited, 'a second supervisor kept running beside a live one');
    const after = fs.readFileSync(path.join(discoveryDir, 'agent-service.json'), 'utf8');
    assert.equal(after, before, 'the second supervisor changed the discovery file');
    console.log('test3 OK: a supervisor exits when another live one owns the discovery file');
  } finally {
    if (second && second.exitCode === null) second.kill('SIGKILL');
    standIn.kill('SIGKILL');
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// RACES_ONLY=<n> runs one check, to record each one's failure on its own.
const tests = [
  test1_lockIsNeverHeldTwice,
  test2_callerWaitsForRestartingSupervisor,
  test3_supervisorExitsWhenAnotherIsAlive,
];
const only = Number(process.env.RACES_ONLY);
for (const [index, test] of tests.entries()) {
  if (!only || only === index + 1) await test();
}
console.log('all race checks passed');
