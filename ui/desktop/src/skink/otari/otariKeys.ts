// Which Otari providers Skink saved, one per Otari API, so Settings never
// mistakes a provider the user made by hand for one of them. With each, the
// key Skink's sign-in issued, kept only so Skink can revoke it later: goose
// holds the working copy as a secret and hands the app back only a masked
// value. The key is encrypted with the system keychain (Electron's
// safeStorage) and lives in the main process; the renderer never reads it.
// Keys the user pasted are never kept.
import { readFileSync, writeFileSync } from 'node:fs';

export interface OtariKeyRecord {
  provider: string;
  key: string | null;
  manageUrl: string | null;
}

export interface OtariKeyStore {
  get(api: string): OtariKeyRecord | undefined;
  set(api: string, record: OtariKeyRecord): void;
  delete(api: string): void;
  /** Every Otari whose sign-in key is kept, with that key, the latest sign-in first. */
  keyed(): { api: string; key: string }[];
  /** Every Otari Skink saved, whether or not its key is kept or can be read now. */
  saved(): string[];
}

export interface OtariKeyCipher {
  isEncryptionAvailable(): boolean;
  encryptString(text: string): Buffer;
  decryptString(data: Buffer): string;
}

type StoredRecord = { provider: string; key: string | null; manageUrl: string | null };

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

  const store: OtariKeyStore = {
    get(api) {
      const stored = read()[api];
      if (!stored || typeof stored.provider !== 'string') return undefined;
      let key: string | null = null;
      if (typeof stored.key === 'string' && cipher.isEncryptionAvailable()) {
        try {
          key = cipher.decryptString(Buffer.from(stored.key, 'base64'));
        } catch {
          key = null;
        }
      }
      return {
        provider: stored.provider,
        key,
        manageUrl: typeof stored.manageUrl === 'string' ? stored.manageUrl : null,
      };
    },
    set(api, record) {
      const records = read();
      const encrypt = record.key !== null && cipher.isEncryptionAvailable();
      // Saved last, so keyed() lists the latest sign-in first.
      delete records[api];
      records[api] = {
        provider: record.provider,
        key: encrypt ? cipher.encryptString(record.key!).toString('base64') : null,
        manageUrl: encrypt ? record.manageUrl : null,
      };
      write(records);
    },
    delete(api) {
      const records = read();
      if (!(api in records)) return;
      delete records[api];
      write(records);
    },
    saved() {
      return Object.keys(read()).reverse();
    },
    keyed() {
      return Object.keys(read())
        .reverse()
        .flatMap((api) => {
          const key = store.get(api)?.key;
          return key ? [{ api, key }] : [];
        });
    },
  };
  return store;
}
