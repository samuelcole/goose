import fs from 'node:fs';
import { tryExclusiveLock } from './flock.mjs';
import { lockFilePath } from './paths.mjs';

/**
 * Runs fn() while holding the callers' lock in discoveryDir, so two
 * concurrent ensureAgentService callers can't both start a supervisor.
 * Returns { acquired: false } at once if another caller holds it, so this
 * caller can poll for that caller's result instead; otherwise
 * { acquired: true, result }.
 */
export async function withExclusiveLock(discoveryDir, fn) {
  await fs.promises.mkdir(discoveryDir, { recursive: true });
  const fd = tryExclusiveLock(lockFilePath(discoveryDir));
  if (fd === null) return { acquired: false };
  try {
    return { acquired: true, result: await fn() };
  } finally {
    fs.closeSync(fd);
  }
}
