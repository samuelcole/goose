import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { readDiscoveryFile } from './lib/discovery.mjs';
import { withExclusiveLock } from './lib/lock.mjs';
import { isLockHeld } from './lib/flock.mjs';
import { isPidAlive } from './lib/pidAlive.mjs';
import { pinnedStatusCheck } from './lib/pinnedHttp.mjs';
import { resolveDiscoveryDir, resolveGoosePathRoot, supervisorLockFilePath } from './lib/paths.mjs';

export { resolveDiscoveryDir, resolveGoosePathRoot } from './lib/paths.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SKINKD_PATH = path.join(__dirname, 'skinkd.mjs');

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function statusUrlFromAcpUrl(acpUrl) {
  const url = new URL(acpUrl);
  const scheme = url.protocol === 'wss:' ? 'https:' : 'http:';
  return `${scheme}//${url.hostname}:${url.port}/status`;
}

async function probeHealthy(discoveryDir) {
  const data = await readDiscoveryFile(discoveryDir);
  if (!data) return null;
  if (!isPidAlive(data.goosePid)) return null;

  const probe = await pinnedStatusCheck(statusUrlFromAcpUrl(data.acpUrl), data.certFingerprint);
  if (!probe.ok) return null;

  return {
    acpUrl: data.acpUrl,
    secret: data.secret,
    certFingerprint: data.certFingerprint,
    pid: data.pid,
  };
}

// Inside the Electron app, process.execPath is the Electron binary, which
// would start a second app instead of running skinkd.mjs as a Node script.
export function supervisorSpawnEnv(baseEnv, versions, discoveryDir, goosePathRoot, opts) {
  return {
    ...baseEnv,
    ...(versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {}),
    SKINK_AGENT_SERVICE_DIR: discoveryDir,
    SKINK_AGENT_SERVICE_GOOSE_PATH_ROOT: goosePathRoot,
    ...(opts.env ?? {}),
  };
}

function spawnSupervisor(discoveryDir, goosePathRoot, opts) {
  const child = spawn(process.execPath, [SKINKD_PATH, 'run'], {
    detached: true,
    stdio: 'ignore',
    env: supervisorSpawnEnv(process.env, process.versions, discoveryDir, goosePathRoot, opts),
  });
  child.unref();
  return child;
}

// A running supervisor holds its lock from before it starts goose until it
// exits, so this covers one that is starting, restarting goose or stopping.
function supervisorRunning(discoveryDir) {
  return isLockHeld(supervisorLockFilePath(discoveryDir));
}

function timedOut(discoveryDir) {
  return new Error(
    `timed out waiting for the Skink agent service to publish a healthy discovery file in ${discoveryDir}`
  );
}

// Waits for the service to become healthy, starting a supervisor whenever
// none is running: at first, and again if the one we waited on exits (it
// was stopping, or gave up on goose).
async function startAndWait(discoveryDir, goosePathRoot, opts, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const healthy = await probeHealthy(discoveryDir);
    if (healthy) return healthy;
    if (!supervisorRunning(discoveryDir)) {
      const child = spawnSupervisor(discoveryDir, goosePathRoot, opts);
      while (
        !supervisorRunning(discoveryDir) &&
        child.exitCode === null &&
        child.signalCode === null &&
        Date.now() < deadline
      ) {
        await delay(50);
      }
    }
    if (Date.now() > deadline) throw timedOut(discoveryDir);
    await delay(150);
  }
}

/**
 * Ensures exactly one `goose serve --enable-scheduler` instance is running
 * on this machine, owned by a detached supervisor process that outlives the
 * caller, and returns how to reach it. See distro/agent-service/README.md
 * for the discovery-file contract and the race-safety design this
 * implements (readDiscoveryFile/pinnedStatusCheck/withExclusiveLock above).
 *
 * opts:
 *   discoveryDir         - override SKINK_AGENT_SERVICE_DIR. Tests must set this.
 *   goosePathRoot        - override the real, shared GOOSE_PATH_ROOT. Tests must set this.
 *   env                  - extra env vars passed to the spawned supervisor.
 *   waitTimeoutMs         - how long to wait on another process's in-flight start (default 30000).
 *   startTimeoutMs        - how long to wait for our own spawned supervisor to come up (default 30000).
 */
export async function ensureAgentService(opts = {}) {
  const discoveryDir = resolveDiscoveryDir(opts);
  const goosePathRoot = resolveGoosePathRoot(opts);
  const waitDeadline = Date.now() + (opts.waitTimeoutMs ?? 30000);

  for (;;) {
    const healthy = await probeHealthy(discoveryDir);
    if (healthy) return healthy;

    const lockOutcome = await withExclusiveLock(discoveryDir, () =>
      startAndWait(discoveryDir, goosePathRoot, opts, opts.startTimeoutMs ?? 30000)
    );

    if (lockOutcome.acquired) {
      return lockOutcome.result;
    }

    if (Date.now() > waitDeadline) {
      throw new Error(
        `timed out waiting for another process to start the Skink agent service in ${discoveryDir}`
      );
    }
    await delay(200);
  }
}
