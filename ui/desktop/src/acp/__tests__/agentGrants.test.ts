import { beforeEach, describe, expect, it, vi } from 'vitest';

const SITE = 'https://tale.fyi';

async function load() {
  vi.resetModules();
  return import('../agentGrants');
}

async function fresh() {
  const grants = await load();
  grants.resetAgentGrantsForTests();
  return grants;
}

describe('agentGrants', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('has no grant until the user answers', async () => {
    const grants = await fresh();
    expect(grants.listAgentPermissions('s1', SITE)).toEqual({
      origin: SITE,
      scopes: {
        'model:prompt': 'not-granted',
        'model:tools': 'not-granted',
        'mcp:tools.list': 'not-granted',
        'mcp:tools.call': 'not-granted',
        'mcp:servers.register': 'not-granted',
      },
      allowedTools: [],
    });
  });

  it('asks once, naming the site, the scopes and the reason', async () => {
    const grants = await fresh();
    const result = grants.requestAgentPermissions('s1', 'd1', SITE, ['model:prompt'], 'To help');
    const prompt = grants.getAgentPrompt();
    expect(prompt).toMatchObject({
      sessionId: 's1',
      documentId: 'd1',
      origin: SITE,
      scopes: ['model:prompt'],
      reason: 'To help',
    });
    prompt!.answer('session');
    await expect(result).resolves.toEqual({
      granted: true,
      scopes: { 'model:prompt': 'granted-once' },
      allowedTools: [],
    });
    expect(grants.getAgentPrompt()).toBeNull();
  });

  it('"This session" grants that chat session only', async () => {
    const grants = await fresh();
    const result = grants.requestAgentPermissions('s1', 'd1', SITE, ['model:prompt'], '');
    grants.getAgentPrompt()!.answer('session');
    await result;
    expect(grants.listAgentPermissions('s1', SITE).scopes['model:prompt']).toBe('granted-once');
    expect(grants.listAgentPermissions('s2', SITE).scopes['model:prompt']).toBe('not-granted');
    expect(grants.listAgentSites()).toEqual({ allowed: [], blocked: [] });
  });

  it('"Always" grants every session and survives a reload', async () => {
    const grants = await fresh();
    const result = grants.requestAgentPermissions(
      's1',
      'd1',
      SITE,
      ['model:prompt', 'mcp:tools.list'],
      ''
    );
    grants.getAgentPrompt()!.answer('always');
    await result;
    expect(grants.listAgentPermissions('s2', SITE).scopes['mcp:tools.list']).toBe('granted-always');

    const reloaded = await load();
    expect(reloaded.listAgentPermissions('s3', SITE).scopes).toMatchObject({
      'model:prompt': 'granted-always',
      'mcp:tools.list': 'granted-always',
      'model:tools': 'not-granted',
    });
    expect(reloaded.listAgentSites()).toEqual({ allowed: [SITE], blocked: [] });
  });

  it('grants only the scopes asked for', async () => {
    const grants = await fresh();
    const result = grants.requestAgentPermissions('s1', 'd1', SITE, ['model:prompt'], '');
    grants.getAgentPrompt()!.answer('always');
    await result;
    expect(grants.listAgentPermissions('s1', SITE).scopes['mcp:tools.call']).toBe('not-granted');
  });

  it('does not ask again for scopes already granted', async () => {
    const grants = await fresh();
    const first = grants.requestAgentPermissions('s1', 'd1', SITE, ['model:prompt'], '');
    grants.getAgentPrompt()!.answer('session');
    await first;
    await expect(
      grants.requestAgentPermissions('s1', 'd1', SITE, ['model:prompt'], '')
    ).resolves.toEqual({
      granted: true,
      scopes: { 'model:prompt': 'granted-once' },
      allowedTools: [],
    });
    expect(grants.getAgentPrompt()).toBeNull();
  });

  it('"Not now" grants nothing and stops asking for the rest of that page only', async () => {
    const grants = await fresh();
    const first = grants.requestAgentPermissions('s1', 'd1', SITE, ['model:prompt'], '');
    grants.getAgentPrompt()!.answer('not-now');
    await expect(first).resolves.toEqual({
      granted: false,
      scopes: { 'model:prompt': 'not-granted' },
      allowedTools: [],
    });

    // Same page asking again: no prompt, still not granted.
    await expect(
      grants.requestAgentPermissions('s1', 'd1', SITE, ['model:prompt'], '')
    ).resolves.toMatchObject({ granted: false });
    expect(grants.getAgentPrompt()).toBeNull();

    // The next visit (a new document) asks again.
    void grants.requestAgentPermissions('s1', 'd2', SITE, ['model:prompt'], '');
    expect(grants.getAgentPrompt()?.documentId).toBe('d2');
    expect(grants.listAgentSites()).toEqual({ allowed: [], blocked: [] });
  });

  it('"Never" denies every scope without asking, in every session, after a reload', async () => {
    const grants = await fresh();
    const first = grants.requestAgentPermissions('s1', 'd1', SITE, ['model:prompt'], '');
    grants.getAgentPrompt()!.answer('never');
    await expect(first).resolves.toEqual({
      granted: false,
      scopes: { 'model:prompt': 'denied' },
      allowedTools: [],
    });

    const reloaded = await load();
    await expect(
      reloaded.requestAgentPermissions('s2', 'd9', SITE, ['model:tools'], '')
    ).resolves.toEqual({ granted: false, scopes: { 'model:tools': 'denied' }, allowedTools: [] });
    expect(reloaded.getAgentPrompt()).toBeNull();
    expect(reloaded.listAgentPermissions('s2', SITE).scopes['mcp:tools.call']).toBe('denied');
    expect(reloaded.listAgentSites()).toEqual({ allowed: [], blocked: [SITE] });
  });

  it('"Never" also drops grants the site already had', async () => {
    const grants = await fresh();
    const first = grants.requestAgentPermissions('s1', 'd1', SITE, ['model:prompt'], '');
    grants.getAgentPrompt()!.answer('always');
    await first;
    const second = grants.requestAgentPermissions('s1', 'd1', SITE, ['model:tools'], '');
    grants.getAgentPrompt()!.answer('never');
    await second;
    expect(grants.listAgentPermissions('s1', SITE).scopes['model:prompt']).toBe('denied');
    expect(grants.listAgentSites()).toEqual({ allowed: [], blocked: [SITE] });
  });

  it('answers scopes Skink does not offer as not-granted, and never asks for them', async () => {
    const grants = await fresh();
    await expect(
      grants.requestAgentPermissions('s1', 'd1', SITE, ['browser:activeTab.read', 'nonsense'], '')
    ).resolves.toEqual({
      granted: false,
      scopes: { 'browser:activeTab.read': 'not-granted', nonsense: 'not-granted' },
      allowedTools: [],
    });
    expect(grants.getAgentPrompt()).toBeNull();
  });

  it('asks only for the offered scopes in a mixed request, and is not granted overall', async () => {
    const grants = await fresh();
    const result = grants.requestAgentPermissions(
      's1',
      'd1',
      SITE,
      ['model:prompt', 'browser:activeTab.read'],
      ''
    );
    expect(grants.getAgentPrompt()?.scopes).toEqual(['model:prompt']);
    grants.getAgentPrompt()!.answer('session');
    await expect(result).resolves.toEqual({
      granted: false,
      scopes: { 'model:prompt': 'granted-once', 'browser:activeTab.read': 'not-granted' },
      allowedTools: [],
    });
  });

  it('removing a site in Settings drops its grants at once, and lets a blocked site ask again', async () => {
    const grants = await fresh();
    const first = grants.requestAgentPermissions('s1', 'd1', SITE, ['model:prompt'], '');
    grants.getAgentPrompt()!.answer('always');
    await first;
    const session = grants.requestAgentPermissions('s1', 'd1', SITE, ['model:tools'], '');
    grants.getAgentPrompt()!.answer('session');
    await session;

    grants.forgetAgentSite(SITE);
    expect(grants.listAgentPermissions('s1', SITE).scopes).toMatchObject({
      'model:prompt': 'not-granted',
      'model:tools': 'not-granted',
    });
    expect(grants.listAgentSites()).toEqual({ allowed: [], blocked: [] });

    const blocked = grants.requestAgentPermissions(
      's1',
      'd1',
      'https://spam.example',
      ['model:prompt'],
      ''
    );
    grants.getAgentPrompt()!.answer('never');
    await blocked;
    grants.forgetAgentSite('https://spam.example');
    void grants.requestAgentPermissions('s1', 'd2', 'https://spam.example', ['model:prompt'], '');
    expect(grants.getAgentPrompt()?.origin).toBe('https://spam.example');
  });

  it('a page that goes away takes its question down and grants nothing', async () => {
    const grants = await fresh();
    const result = grants.requestAgentPermissions('s1', 'd1', SITE, ['model:prompt'], '');
    const prompt = grants.getAgentPrompt()!;
    grants.withdrawAgentPrompts('s1', 'd1');
    await expect(result).resolves.toMatchObject({ granted: false });
    expect(grants.getAgentPrompt()).toBeNull();
    // A click on the stale prompt's buttons grants nothing.
    prompt.answer('always');
    expect(grants.listAgentPermissions('s1', SITE).scopes['model:prompt']).toBe('not-granted');
  });

  it('a second request while one is open waits its turn instead of replacing it', async () => {
    const grants = await fresh();
    const first = grants.requestAgentPermissions('s1', 'd1', SITE, ['model:prompt'], '');
    const second = grants.requestAgentPermissions(
      's2',
      'd2',
      'https://other.example',
      ['model:prompt'],
      ''
    );
    expect(grants.getAgentPrompt()?.origin).toBe(SITE);
    grants.getAgentPrompt()!.answer('session');
    await first;
    expect(grants.getAgentPrompt()?.origin).toBe('https://other.example');
    grants.getAgentPrompt()!.answer('not-now');
    await expect(second).resolves.toMatchObject({ granted: false });
  });

  it('ignores corrupt stored data', async () => {
    localStorage.setItem('goose.pages.agentAlways', '{"https://tale.fyi": "everything"}');
    localStorage.setItem('goose.pages.agentNever', 'not json');
    const grants = await load();
    expect(grants.listAgentPermissions('s1', SITE).scopes['model:prompt']).toBe('not-granted');
    expect(grants.listAgentSites()).toEqual({ allowed: [], blocked: [] });
  });

  it('answers mcp:servers.register from the site-access grant, asking with its prompt', async () => {
    const grants = await fresh();
    const pageGrants = await import('../pageGrants');
    pageGrants.resetPageGrantsForTests();

    const result = grants.requestAgentPermissions(
      's1',
      'd1',
      SITE,
      ['mcp:servers.register'],
      'To offer its tools'
    );
    expect(grants.getAgentPrompt()).toBeNull();
    const prompt = pageGrants.getGrantPrompt();
    expect(prompt).toMatchObject({ sessionId: 's1', origin: SITE });
    prompt!.answer('session');
    await expect(result).resolves.toEqual({
      granted: true,
      scopes: { 'mcp:servers.register': 'granted-once' },
      allowedTools: [],
    });
    expect(grants.listAgentPermissions('s1', SITE).scopes['mcp:servers.register']).toBe(
      'granted-once'
    );
    expect(grants.listAgentPermissions('s2', SITE).scopes['mcp:servers.register']).toBe(
      'not-granted'
    );
  });

  it('reports an Always site-access grant as granted-always, without asking', async () => {
    const grants = await fresh();
    const pageGrants = await import('../pageGrants');
    pageGrants.resetPageGrantsForTests();
    void pageGrants.requestGrant('s9', SITE);
    pageGrants.getGrantPrompt()!.answer('always');

    await expect(
      grants.requestAgentPermissions('s1', 'd1', SITE, ['mcp:servers.register'], '')
    ).resolves.toMatchObject({
      granted: true,
      scopes: { 'mcp:servers.register': 'granted-always' },
    });
    expect(pageGrants.getGrantPrompt()).toBeNull();
  });

  it('a No to site access quiets that page, and the next visit can ask again', async () => {
    const grants = await fresh();
    const pageGrants = await import('../pageGrants');
    pageGrants.resetPageGrantsForTests();

    const first = grants.requestAgentPermissions('s1', 'd1', SITE, ['mcp:servers.register'], '');
    pageGrants.getGrantPrompt()!.answer('no');
    await expect(first).resolves.toMatchObject({
      granted: false,
      scopes: { 'mcp:servers.register': 'not-granted' },
    });
    await grants.requestAgentPermissions('s1', 'd1', SITE, ['mcp:servers.register'], '');
    expect(pageGrants.getGrantPrompt()).toBeNull();

    void grants.requestAgentPermissions('s1', 'd2', SITE, ['mcp:servers.register'], '');
    expect(pageGrants.getGrantPrompt()).not.toBeNull();
  });

  it('a Never for using your agent leaves site access alone', async () => {
    const grants = await fresh();
    const pageGrants = await import('../pageGrants');
    pageGrants.resetPageGrantsForTests();
    const asked = grants.requestAgentPermissions('s1', 'd1', SITE, ['model:prompt'], '');
    grants.getAgentPrompt('s1')!.answer('never');
    await asked;

    void grants.requestAgentPermissions('s1', 'd1', SITE, ['mcp:servers.register'], '');
    expect(pageGrants.getGrantPrompt()).not.toBeNull();
  });

  it('a site-access question replaced by the agent’s own is not a No from the user', async () => {
    const grants = await fresh();
    const pageGrants = await import('../pageGrants');
    pageGrants.resetPageGrantsForTests();

    const first = grants.requestAgentPermissions('s1', 'd1', SITE, ['mcp:servers.register'], '');
    void pageGrants.requestGrant('s1', 'https://other.example');
    await expect(first).resolves.toMatchObject({ granted: false });
    pageGrants.getGrantPrompt()!.answer('no');

    void grants.requestAgentPermissions('s1', 'd1', SITE, ['mcp:servers.register'], '');
    expect(pageGrants.getGrantPrompt()).toMatchObject({ origin: SITE });
  });
});
