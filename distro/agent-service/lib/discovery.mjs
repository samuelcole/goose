import fs from 'node:fs';
import path from 'node:path';
import { discoveryFilePath } from './paths.mjs';

export const DISCOVERY_VERSION = 1;

/**
 * Reads the discovery file, returning null for anything that isn't a usable
 * v1 record: missing, unreadable, corrupt JSON, or the wrong shape. Callers
 * treat null the same as "no live instance" rather than throwing.
 */
export async function readDiscoveryFile(discoveryDir) {
  try {
    const raw = await fs.promises.readFile(discoveryFilePath(discoveryDir), 'utf8');
    const data = JSON.parse(raw);
    if (
      data &&
      data.version === DISCOVERY_VERSION &&
      typeof data.acpUrl === 'string' &&
      typeof data.secret === 'string' &&
      typeof data.certFingerprint === 'string' &&
      typeof data.pid === 'number' &&
      typeof data.goosePid === 'number'
    ) {
      return data;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Writes the discovery file atomically (temp file in the same directory,
 * then rename) with mode 0600, so a reader never sees a half-written file
 * and the secret never sits world-readable even for an instant.
 */
export async function writeDiscoveryFileAtomic(discoveryDir, data) {
  await fs.promises.mkdir(discoveryDir, { recursive: true });
  const target = discoveryFilePath(discoveryDir);
  const tmpPath = path.join(discoveryDir, `.${path.basename(target)}.${process.pid}.${Date.now()}.tmp`);
  const payload = JSON.stringify({ version: DISCOVERY_VERSION, ...data }, null, 2);

  const handle = await fs.promises.open(tmpPath, 'w', 0o600);
  try {
    await handle.writeFile(payload, 'utf8');
  } finally {
    await handle.close();
  }
  await fs.promises.rename(tmpPath, target);
  await fs.promises.chmod(target, 0o600);
}

export async function removeDiscoveryFile(discoveryDir) {
  await fs.promises.rm(discoveryFilePath(discoveryDir), { force: true });
}
