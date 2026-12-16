import fs from 'node:fs';
import path from 'node:path';
import { lockFilePath } from './paths.mjs';
import { isPidAlive } from './pidAlive.mjs';

const MAX_STALE_LOCK_RETRIES = 5;

async function isLockStale(lockPath) {
  try {
    const raw = await fs.promises.readFile(lockPath, 'utf8');
    const data = JSON.parse(raw);
    return !isPidAlive(data.pid);
  } catch {
    // A lock is linked into place already written, so an unreadable one was
    // left corrupt, not caught mid-write.
    return true;
  }
}

/**
 * Runs fn() while holding an exclusive lock on discoveryDir's lockfile, so
 * two concurrent ensureAgentService callers can't both decide to spawn a
 * supervisor. The lock is written to a temporary file and then hard-linked
 * into place: link() fails with EEXIST if the lock exists, so exactly one
 * caller succeeds, and nobody ever sees a lock without its pid. A lock left behind by a process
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
    const tmpPath = path.join(
      discoveryDir,
      `.${path.basename(lockPath)}.${process.pid}.${Date.now()}.${attempt}.tmp`
    );
    await fs.promises.writeFile(
      tmpPath,
      JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }),
      { encoding: 'utf8', mode: 0o600, flag: 'wx' }
    );
    try {
      await fs.promises.link(tmpPath, lockPath);
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      if (await isLockStale(lockPath)) {
        await fs.promises.unlink(lockPath).catch(() => {});
        continue;
      }
      return { acquired: false };
    } finally {
      await fs.promises.unlink(tmpPath).catch(() => {});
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
