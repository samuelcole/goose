import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createOtariKeyStore, type OtariKeyCipher } from './otariKeys';

const cipher = (available = true): OtariKeyCipher => ({
  isEncryptionAvailable: () => available,
  encryptString: (text) => Buffer.from([...Buffer.from(text)].map((b) => b ^ 0x5a)),
  decryptString: (data) => Buffer.from([...data].map((b) => b ^ 0x5a)).toString(),
});

const file = () => join(mkdtempSync(join(tmpdir(), 'otari-keys-')), 'keys.json');
const record = { key: 'otari-secret-key', manageUrl: 'https://otari.ai/keys/1' };

describe('createOtariKeyStore', () => {
  it('keeps a key across restarts, and never writes it in the clear', () => {
    const path = file();
    createOtariKeyStore(path, cipher()).set('https://otari.ai/api/v1', record);
    expect(readFileSync(path, 'utf8')).not.toContain('otari-secret-key');
    expect(createOtariKeyStore(path, cipher()).get('https://otari.ai/api/v1')).toEqual(record);
  });

  it('forgets a key', () => {
    const path = file();
    const store = createOtariKeyStore(path, cipher());
    store.set('https://otari.ai/api/v1', record);
    store.delete('https://otari.ai/api/v1');
    expect(createOtariKeyStore(path, cipher()).get('https://otari.ai/api/v1')).toBeUndefined();
  });

  it('keeps nothing when the system has no encryption', () => {
    const path = file();
    const store = createOtariKeyStore(path, cipher(false));
    store.set('https://otari.ai/api/v1', record);
    expect(store.get('https://otari.ai/api/v1')).toBeUndefined();
  });

  it('treats an unreadable file as empty', () => {
    const path = file();
    writeFileSync(path, 'not json');
    expect(createOtariKeyStore(path, cipher()).get('https://otari.ai/api/v1')).toBeUndefined();
  });
});
