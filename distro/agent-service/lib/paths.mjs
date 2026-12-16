import os from 'node:os';
import path from 'node:path';

const DISCOVERY_FILE_NAME = 'agent-service.json';
const LOCK_FILE_NAME = 'agent-service.lock';

/**
 * The directory where ensureAgentService publishes its discovery file, and
 * where its lockfile lives. Overridable so every test run (and every future
 * caller that isn't the Skink app) can point somewhere throwaway; production
 * code should leave this unset and get Skink's real Application Support dir.
 */
export function resolveDiscoveryDir(opts = {}) {
  if (opts.discoveryDir) return opts.discoveryDir;
  if (process.env.SKINK_AGENT_SERVICE_DIR) return process.env.SKINK_AGENT_SERVICE_DIR;
  return path.join(os.homedir(), 'Library', 'Application Support', 'Skink');
}

export function discoveryFilePath(discoveryDir) {
  return path.join(discoveryDir, DISCOVERY_FILE_NAME);
}

export function lockFilePath(discoveryDir) {
  return path.join(discoveryDir, LOCK_FILE_NAME);
}

// Held by the running supervisor for its whole life.
export function supervisorLockFilePath(discoveryDir) {
  return path.join(discoveryDir, 'agent-service.supervisor.lock');
}

/**
 * Where the shared goose data root lives. Mirrors
 * ui/desktop/src/skink/gooseData.ts's own default (Electron's userData dir,
 * joined with "goose") so a caller outside Electron lands on the same real
 * directory the Skink desktop app already uses, without inventing a second
 * notion of where Skink's data lives. Still always overridable, and tests
 * must always override it to a throwaway directory.
 */
export function resolveGoosePathRoot(opts = {}) {
  if (opts.goosePathRoot) return opts.goosePathRoot;
  if (process.env.SKINK_AGENT_SERVICE_GOOSE_PATH_ROOT) {
    return process.env.SKINK_AGENT_SERVICE_GOOSE_PATH_ROOT;
  }
  if (process.env.GOOSE_PATH_ROOT) return process.env.GOOSE_PATH_ROOT;
  return path.join(os.homedir(), 'Library', 'Application Support', 'Skink', 'goose');
}
