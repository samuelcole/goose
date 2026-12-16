import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { readDiscoveryFile } from './lib/discovery.mjs';
import { withExclusiveLock } from './lib/lock.mjs';
import { isPidAlive, isSupervisorAlive } from './lib/pidAlive.mjs';
import { pinnedStatusCheck } from './lib/pinnedHttp.mjs';
import { resolveDiscoveryDir, resolveGoosePathRoot } from './lib/paths.mjs';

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
}

async function waitForHealthy(discoveryDir, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const healthy = await probeHealthy(discoveryDir);
    if (healthy) return healthy;
    if (Date.now() > deadline) {
      throw new Error(
        `timed out waiting for the Skink agent service to publish a healthy discovery file in ${discoveryDir}`
      );
    }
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

    const lockOutcome = await withExclusiveLock(discoveryDir, async () => {
      const recheck = await probeHealthy(discoveryDir);
      if (recheck) return recheck;
      // A live supervisor between goose exiting and the next goose being
      // ready: wait for it rather than start a second one.
      const published = await readDiscoveryFile(discoveryDir);
      if (published && isSupervisorAlive(published.pid)) {
        return waitForHealthy(discoveryDir, opts.startTimeoutMs ?? 30000);
      }
      spawnSupervisor(discoveryDir, goosePathRoot, opts);
      return waitForHealthy(discoveryDir, opts.startTimeoutMs ?? 30000);
    });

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
