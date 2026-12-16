import { execFileSync } from 'node:child_process';

/**
 * Whether a pid names a live process, without being able to signal it
 * ourselves. ESRCH means no such process; EPERM means it exists but belongs
 * to someone else, which still counts as alive.
 */
export function isPidAlive(pid) {
  if (!pid || typeof pid !== 'number' || !Number.isFinite(pid)) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return Boolean(err) && err.code === 'EPERM';
  }
}

/**
 * Whether a pid is a live skinkd supervisor, not just any process: after a
 * supervisor dies, its pid can be reused by something unrelated.
 */
export function isSupervisorAlive(pid) {
  if (!isPidAlive(pid)) return false;
  try {
    const command = execFileSync('ps', ['-o', 'command=', '-p', String(pid)], {
      encoding: 'utf8',
    });
    return command.includes('skinkd.mjs');
  } catch {
    return false;
  }
}
