import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { applySkinkGooseData } from './gooseData';

const userData = path.resolve('/Users/someone/Library/Application Support/Skink');

describe('applySkinkGooseData', () => {
  it("gives goose Skink's own data folder and keychain item by default", () => {
    const env: Record<string, string | undefined> = {};
    const root = applySkinkGooseData(env, userData);
    expect(root).toBe(path.join(userData, 'goose'));
    expect(env.GOOSE_PATH_ROOT).toBe(path.join(userData, 'goose'));
    expect(env.GOOSE_KEYRING_SERVICE).toBe('Skink');
  });

  it('never falls back to the shared goose folder for a rejected root', () => {
    const env: Record<string, string | undefined> = { GOOSE_PATH_ROOT: 'relative/root' };
    expect(applySkinkGooseData(env, userData)).toBe(path.join(userData, 'goose'));
    expect(env.GOOSE_PATH_ROOT).toBe(path.join(userData, 'goose'));
  });

  it('keeps an explicit root and keychain item, for checks and tests', () => {
    const explicit = path.resolve('/tmp/goose-check');
    const env: Record<string, string | undefined> = {
      GOOSE_PATH_ROOT: explicit,
      GOOSE_KEYRING_SERVICE: 'Skink check',
    };
    expect(applySkinkGooseData(env, userData)).toBe(explicit);
    expect(env.GOOSE_KEYRING_SERVICE).toBe('Skink check');
  });

  it('replaces a blank keychain item name', () => {
    const env: Record<string, string | undefined> = { GOOSE_KEYRING_SERVICE: '  ' };
    applySkinkGooseData(env, userData);
    expect(env.GOOSE_KEYRING_SERVICE).toBe('Skink');
  });
});
