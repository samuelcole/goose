import { beforeEach, describe, expect, it, vi } from 'vitest';

describe('pageGrants', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('does not honor the legacy open-site allowed-origins list as an expose grant', async () => {
    localStorage.setItem('goose.webPane.allowedOrigins', JSON.stringify(['https://tale.fyi']));
    vi.resetModules();
    const grants = await import('../pageGrants');
    expect(grants.listAlwaysOrigins()).toEqual([]);
    expect(grants.hasGrant('s1', 'https://tale.fyi')).toBe(false);
    // An expose grant covers more than the old open-site answer, so the key
    // is left alone rather than migrated or cleared.
    expect(localStorage.getItem('goose.webPane.allowedOrigins')).toBe(
      JSON.stringify(['https://tale.fyi'])
    );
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

  it('a withdrawn prompt grants nothing, even if its buttons are clicked afterwards', async () => {
    vi.resetModules();
    const grants = await import('../pageGrants');
    grants.resetPageGrantsForTests();
    const asked = grants.requestGrant('s1', 'https://tale.fyi');
    const shown = grants.getGrantPrompt()!;
    grants.withdrawGrantPrompt('s1', 'https://tale.fyi');
    expect(await asked).toBe('no');

    shown.answer('always');
    expect(grants.hasGrant('s1', 'https://tale.fyi')).toBe(false);
    expect(grants.listAlwaysOrigins()).toEqual([]);
  });

  it('answering a prompt that a newer ask replaced neither grants nor takes down the newer prompt', async () => {
    vi.resetModules();
    const grants = await import('../pageGrants');
    grants.resetPageGrantsForTests();
    const first = grants.requestGrant('s1', 'https://tale.fyi');
    const firstShown = grants.getGrantPrompt()!;
    const second = grants.requestGrant('s1', 'https://tale.fyi');
    expect(await first).toBe('no');

    firstShown.answer('always');
    expect(grants.hasGrant('s1', 'https://tale.fyi')).toBe(false);
    const current = grants.getGrantPrompt();
    expect(current).not.toBeNull();
    expect(current).not.toBe(firstShown);

    current!.answer('session');
    expect(await second).toBe('session');
    expect(grants.hasGrant('s1', 'https://tale.fyi')).toBe(true);
  });
});
