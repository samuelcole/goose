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
