import fs from 'node:fs';

// macOS open(2)'s O_EXLOCK: an exclusive flock taken atomically with the
// open. Node doesn't export the constant. The kernel drops the lock when the
// holder closes it or dies, however it dies, so there is never a stale lock
// to clear. Lock files are never deleted: a new file would carry a separate
// lock, and two processes could each hold one.
const O_EXLOCK = 0x20;
const FLAGS = fs.constants.O_RDWR | fs.constants.O_CREAT | O_EXLOCK | fs.constants.O_NONBLOCK;

/** The lock's fd, or null if another open file holds it. */
export function tryExclusiveLock(lockPath) {
  try {
    return fs.openSync(lockPath, FLAGS, 0o600);
  } catch (err) {
    if (err.code === 'EAGAIN' || err.code === 'EWOULDBLOCK') return null;
    throw err;
  }
}

export function isLockHeld(lockPath) {
  const fd = tryExclusiveLock(lockPath);
  if (fd === null) return true;
  fs.closeSync(fd);
  return false;
}
