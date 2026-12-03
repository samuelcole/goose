import { beforeEach, describe, expect, it, vi } from 'vitest';

describe('pageGrants', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('migrates the legacy allowed-origins list into Always', async () => {
    localStorage.setItem('goose.webPane.allowedOrigins', JSON.stringify(['https://tale.fyi']));
    vi.resetModules();
    const grants = await import('../pageGrants');
    expect(grants.listAlwaysOrigins()).toEqual(['https://tale.fyi']);
    expect(localStorage.getItem('goose.webPane.allowedOrigins')).toBeNull();
  });

  it('has no grant until the user answers', async () => {
    vi.resetModules();
    const grants = await import('../pageGrants');
    grants.resetPageGrantsForTests();
    expect(grants.hasGrant('s1', 'https://tale.fyi')).toBe(false);
  });

  it('"This session" grants only that session; a second session still has none', async () => {
    vi.resetModules();
    const grants = await import('../pageGrants');
    grants.resetPageGrantsForTests();
    const answered = grants.requestGrant('s1', 'https://tale.fyi');
    grants.getGrantPrompt()!.answer('session');
    await expect(answered).resolves.toBe('session');

    expect(grants.hasGrant('s1', 'https://tale.fyi')).toBe(true);
    expect(grants.hasGrant('s2', 'https://tale.fyi')).toBe(false);
    expect(grants.listAlwaysOrigins()).toEqual([]);
  });

  it('"Always" grants every session and survives a fresh module load', async () => {
    vi.resetModules();
    const grants = await import('../pageGrants');
    grants.resetPageGrantsForTests();
    const answered = grants.requestGrant('s1', 'https://tale.fyi');
    grants.getGrantPrompt()!.answer('always');
    await expect(answered).resolves.toBe('always');

    expect(grants.hasGrant('s2', 'https://tale.fyi')).toBe(true);

    vi.resetModules();
    const reloaded = await import('../pageGrants');
    expect(reloaded.listAlwaysOrigins()).toEqual(['https://tale.fyi']);
  });

  it('"No" grants nothing and does not stick for a later ask', async () => {
    vi.resetModules();
    const grants = await import('../pageGrants');
    grants.resetPageGrantsForTests();
    const first = grants.requestGrant('s1', 'https://tale.fyi');
    grants.getGrantPrompt()!.answer('no');
    await expect(first).resolves.toBe('no');
    expect(grants.hasGrant('s1', 'https://tale.fyi')).toBe(false);

    const second = grants.requestGrant('s1', 'https://tale.fyi');
    expect(grants.getGrantPrompt()).not.toBeNull();
    grants.getGrantPrompt()!.answer('session');
    await expect(second).resolves.toBe('session');
  });

  it('revoking an Always origin removes it live, for every session', async () => {
    vi.resetModules();
    const grants = await import('../pageGrants');
    grants.resetPageGrantsForTests();
    const answered = grants.requestGrant('s1', 'https://tale.fyi');
    grants.getGrantPrompt()!.answer('always');
    await answered;

    grants.revokeGrant('https://tale.fyi');
    expect(grants.hasGrant('s1', 'https://tale.fyi')).toBe(false);
    expect(grants.listAlwaysOrigins()).toEqual([]);
  });

  it('a self-navigated page with no grant surfaces a banner instead of a prompt', async () => {
    vi.resetModules();
    const grants = await import('../pageGrants');
    grants.resetPageGrantsForTests();
    grants.noteUngrantedOffer('s1', 'https://example.com');
    expect(grants.getGrantPrompt()).toBeNull();
    expect(grants.getBanner('s1')).toEqual({ sessionId: 's1', origin: 'https://example.com' });

    grants.answerBanner('s1', 'session');
    expect(grants.getBanner('s1')).toBeNull();
    expect(grants.hasGrant('s1', 'https://example.com')).toBe(true);
  });
});
