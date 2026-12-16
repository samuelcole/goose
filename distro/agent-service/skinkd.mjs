#!/usr/bin/env node
// skinkd — the long-lived supervisor ensureAgentService spawns (detached,
// unref'd) the first time it needs to start the shared goose serve
// instance. It owns exactly one `goose serve` child, republishes the
// discovery file every time that child (re)starts, and respawns it on an
// unexpected exit. It exits on its own only when goose fails to start
// MAX_FAILED_STARTS times in a row, so a caller can start a fresh one; there
// is no idle-timeout shutdown (see distro/agent-service/README.md).
import crypto from 'node:crypto';
import fs from 'node:fs';

import { importGooseServe } from './lib/gooseServeBridge.mjs';
import { writeDiscoveryFileAtomic, readDiscoveryFile, removeDiscoveryFile } from './lib/discovery.mjs';
import { insecureReadinessFetch } from './lib/insecureFetch.mjs';
import { tryExclusiveLock } from './lib/flock.mjs';
import { resolveDiscoveryDir, resolveGoosePathRoot, supervisorLockFilePath } from './lib/paths.mjs';

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const MAX_FAILED_STARTS = 5;

function log(...args) {
  console.error('[skinkd]', ...args);
}

async function runSupervisor() {
  const discoveryDir = resolveDiscoveryDir();
  await fs.promises.mkdir(discoveryDir, { recursive: true });
  const goosePathRoot = resolveGoosePathRoot();
  if (!goosePathRoot) {
    log(
      'no GOOSE_PATH_ROOT resolved; set SKINK_AGENT_SERVICE_GOOSE_PATH_ROOT ' +
        'or GOOSE_PATH_ROOT before running skinkd'
    );
    process.exitCode = 1;
    return;
  }

  // Held, never closed, until this process exits.
  if (tryExclusiveLock(supervisorLockFilePath(discoveryDir)) === null) {
    log(`another supervisor is running for ${discoveryDir}; exiting`);
    return;
  }
  await fs.promises.mkdir(goosePathRoot, { recursive: true });

  const { startGooseServe } = await importGooseServe();

  let shuttingDown = false;
  let currentCleanup = null;

  const onSignal = (signal) => {
    log(`received ${signal}, shutting down`);
    shuttingDown = true;
    const cleanup = currentCleanup;
    (cleanup ? cleanup() : Promise.resolve())
      .catch((err) => log('error during cleanup:', err))
      .finally(async () => {
        await removeDiscoveryFile(discoveryDir).catch(() => {});
        process.exit(0);
      });
  };
  process.on('SIGTERM', () => onSignal('SIGTERM'));
  process.on('SIGINT', () => onSignal('SIGINT'));

  let backoffMs = 1000;
  let failedStarts = 0;
  const maxBackoffMs = 15000;

  // One token and, once bound, one port for the supervisor's whole life, so a
  // client that only retries the address it already has (the desktop app's
  // reconnect) finds goose there again after a restart.
  const secret = crypto.randomBytes(32).toString('hex');
  let port;

  while (!shuttingDown) {
    let result;
    try {
      result = await startGooseServe({
        serverSecret: secret,
        port,
        dir: goosePathRoot,
        tls: true,
        env: { GOOSE_PATH_ROOT: goosePathRoot },
        logger: { info: (...a) => log(...a), error: (...a) => log(...a) },
        readinessFetch: insecureReadinessFetch,
      });
    } catch (err) {
      log('goose serve failed to start:', err instanceof Error ? err.message : err);
      if (shuttingDown) break;
      failedStarts += 1;
      if (failedStarts >= MAX_FAILED_STARTS) {
        log(`goose failed to start ${failedStarts} times in a row; giving up`);
        await removeDiscoveryFile(discoveryDir).catch(() => {});
        process.exit(1);
      }
      // The old port may have been taken; clients then rediscover the new one.
      port = undefined;
      await delay(backoffMs);
      backoffMs = Math.min(backoffMs * 2, maxBackoffMs);
      continue;
    }

    backoffMs = 1000;
    failedStarts = 0;
    port = Number(new URL(result.acpUrl).port);
    currentCleanup = result.cleanup;

    await writeDiscoveryFileAtomic(discoveryDir, {
      acpUrl: result.acpUrl,
      secret,
      certFingerprint: result.certFingerprint,
      pid: process.pid,
      goosePid: result.process.pid,
      startedAt: new Date().toISOString(),
    });
    log(`goose serve ready, goosePid=${result.process.pid}`);

    await new Promise((resolve) => {
      result.process.once('exit', (code, signal) => {
        log(`goose serve exited (code=${code}, signal=${signal})`);
        resolve();
      });
    });
    currentCleanup = null;

    if (shuttingDown) break;
    await delay(1000);
  }
}

async function stopSupervisor() {
  const discoveryDir = resolveDiscoveryDir();
  const data = await readDiscoveryFile(discoveryDir);
  if (!data) {
    log('no discovery file found; nothing to stop');
    return;
  }
  try {
    process.kill(data.pid, 'SIGTERM');
    log(`sent SIGTERM to supervisor pid ${data.pid}`);
  } catch (err) {
    log(`could not signal supervisor pid ${data.pid}:`, err instanceof Error ? err.message : err);
    process.exitCode = 1;
  }
}

const [, , command] = process.argv;
if (command === 'run') {
  runSupervisor().catch((err) => {
    log('fatal:', err);
    process.exitCode = 1;
  });
} else if (command === 'stop') {
  stopSupervisor().catch((err) => {
    log('fatal:', err);
    process.exitCode = 1;
  });
} else {
  console.error('usage: skinkd.mjs <run|stop>');
  process.exitCode = 1;
}
