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
const record = {
  provider: 'custom_otari__otari_ai',
  key: 'otari-secret-key',
  manageUrl: 'https://otari.ai/keys/1',
};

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

  it('keeps no key when the system has no encryption, only which provider it saved', () => {
    const path = file();
    const store = createOtariKeyStore(path, cipher(false));
    store.set('https://otari.ai/api/v1', record);
    expect(readFileSync(path, 'utf8')).not.toContain('otari-secret-key');
    expect(store.get('https://otari.ai/api/v1')).toEqual({ ...record, key: null, manageUrl: null });
  });

  it('remembers a provider saved without a key', () => {
    const path = file();
    createOtariKeyStore(path, cipher()).set('http://localhost:8000/api/v1', {
      provider: 'custom_otari',
      key: null,
      manageUrl: null,
    });
    expect(createOtariKeyStore(path, cipher()).get('http://localhost:8000/api/v1')).toEqual({
      provider: 'custom_otari',
      key: null,
      manageUrl: null,
    });
  });

  it('lists only the Otaris whose sign-in key it keeps, for search', () => {
    const path = file();
    const store = createOtariKeyStore(path, cipher());
    store.set('https://otari.ai/api/v1', record);
    store.set('http://localhost:8000/api/v1', { provider: 'pasted', key: null, manageUrl: null });
    expect(createOtariKeyStore(path, cipher()).keyed()).toEqual([
      { api: 'https://otari.ai/api/v1', key: 'otari-secret-key' },
    ]);
    expect(createOtariKeyStore(path, cipher(false)).keyed()).toEqual([]);
  });

  it('lists the Otari signed in to most recently first, so search uses it', () => {
    const path = file();
    const store = createOtariKeyStore(path, cipher());
    store.set('https://a.example/api/v1', { ...record, key: 'key-a' });
    store.set('https://b.example/api/v1', { ...record, key: 'key-b' });
    expect(store.keyed().map((k) => k.key)).toEqual(['key-b', 'key-a']);
    store.set('https://a.example/api/v1', { ...record, key: 'key-a2' });
    expect(store.keyed().map((k) => k.key)).toEqual(['key-a2', 'key-b']);
  });

  it('treats an unreadable file as empty', () => {
    const path = file();
    writeFileSync(path, 'not json');
    expect(createOtariKeyStore(path, cipher()).get('https://otari.ai/api/v1')).toBeUndefined();
  });

  it('lists every saved Otari, even one whose key is not kept or cannot be read', () => {
    const path = file();
    const store = createOtariKeyStore(path, cipher());
    store.set('https://otari.ai/api/v1', record);
    store.set('http://localhost:8000/api/v1', {
      provider: 'otari_local',
      key: null,
      manageUrl: null,
    });
    expect(createOtariKeyStore(path, cipher(false)).saved()).toEqual([
      'https://otari.ai/api/v1',
      'http://localhost:8000/api/v1',
    ]);
    expect(createOtariKeyStore(file(), cipher()).saved()).toEqual([]);
  });
});
