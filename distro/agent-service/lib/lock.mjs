import fs from 'node:fs';
import { lockFilePath } from './paths.mjs';
import { isPidAlive } from './pidAlive.mjs';

const MAX_STALE_LOCK_RETRIES = 5;

async function isLockStale(lockPath) {
  try {
    const raw = await fs.promises.readFile(lockPath, 'utf8');
    const data = JSON.parse(raw);
    return !isPidAlive(data.pid);
  } catch {
    // Unreadable or corrupt: nobody can be relying on it meaningfully.
    return true;
  }
}

/**
 * Runs fn() while holding an exclusive lock on discoveryDir's lockfile, so
 * two concurrent ensureAgentService callers can't both decide to spawn a
 * supervisor. The lock is a plain file created with the O_EXCL-equivalent
 * 'wx' flag: exactly one caller's open() succeeds when the file doesn't
 * exist yet, and everyone else gets EEXIST. A lock left behind by a process
 * that died (crashed before reaching the `finally` below) is detected by
 * checking whether its recorded pid is still alive, and removed so a new
 * caller isn't stuck forever behind a holder that no longer exists.
 *
 * Returns { acquired: false } if another live process holds the lock, so
 * the caller can fall back to polling for that process's result instead of
 * waiting here. Returns { acquired: true, result } otherwise.
 */
export async function withExclusiveLock(discoveryDir, fn) {
  const lockPath = lockFilePath(discoveryDir);
  await fs.promises.mkdir(discoveryDir, { recursive: true });

  for (let attempt = 0; attempt < MAX_STALE_LOCK_RETRIES; attempt += 1) {
    let handle;
    try {
      handle = await fs.promises.open(lockPath, 'wx', 0o600);
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      if (await isLockStale(lockPath)) {
        await fs.promises.unlink(lockPath).catch(() => {});
        continue;
      }
      return { acquired: false };
    }

    try {
      await handle.writeFile(
        JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }),
        'utf8'
      );
    } finally {
      await handle.close();
    }

    try {
      const result = await fn();
      return { acquired: true, result };
    } finally {
      await fs.promises.unlink(lockPath).catch(() => {});
    }
  }

  return { acquired: false };
}
