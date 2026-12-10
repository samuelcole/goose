// The keys Skink's Otari sign-in issued, kept only so Skink can revoke them
// later. goose holds the working copy as a secret and hands the app back
// only a masked value, so revoking needs a copy of its own. It's encrypted
// with the system keychain (Electron's safeStorage), and lives in the main
// process: the renderer never reads it. Keys the user pasted are never kept.
import { readFileSync, writeFileSync } from 'node:fs';

export interface OtariKeyRecord {
  key: string;
  manageUrl: string | null;
}

export interface OtariKeyStore {
  get(api: string): OtariKeyRecord | undefined;
  set(api: string, record: OtariKeyRecord): void;
  delete(api: string): void;
}

export interface OtariKeyCipher {
  isEncryptionAvailable(): boolean;
  encryptString(text: string): Buffer;
  decryptString(data: Buffer): string;
}

type StoredRecord = { key: string; manageUrl: string | null };

/** `file` may be a function, so the path is found only when a key is used. */
export function createOtariKeyStore(
  file: string | (() => string),
  cipher: OtariKeyCipher
): OtariKeyStore {
  const path = () => (typeof file === 'string' ? file : file());
  const read = (): Record<string, StoredRecord> => {
    try {
      const parsed: unknown = JSON.parse(readFileSync(path(), 'utf8'));
      return parsed && typeof parsed === 'object' ? (parsed as Record<string, StoredRecord>) : {};
    } catch {
      return {};
    }
  };
  const write = (records: Record<string, StoredRecord>) =>
    writeFileSync(path(), JSON.stringify(records), { mode: 0o600 });

  return {
    get(api) {
      const stored = read()[api];
      if (!stored || typeof stored.key !== 'string' || !cipher.isEncryptionAvailable()) return;
      try {
        return {
          key: cipher.decryptString(Buffer.from(stored.key, 'base64')),
          manageUrl: typeof stored.manageUrl === 'string' ? stored.manageUrl : null,
        };
      } catch {
        return undefined;
      }
    },
    set(api, record) {
      if (!cipher.isEncryptionAvailable()) return;
      const records = read();
      records[api] = {
        key: cipher.encryptString(record.key).toString('base64'),
        manageUrl: record.manageUrl,
      };
      write(records);
    },
    delete(api) {
      const records = read();
      if (!(api in records)) return;
      delete records[api];
      write(records);
    },
  };
}
