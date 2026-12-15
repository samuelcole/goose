import { beforeEach, describe, expect, it, vi } from 'vitest';

Object.defineProperty(window, 'electron', {
  value: {
    pages: {
      attach: vi.fn(),
      setTools: vi.fn().mockResolvedValue(undefined),
      onCall: () => () => {},
      onCancel: () => () => {},
    },
  },
  writable: true,
});

const registry = await import('../pagesRegistry');
const receipts = await import('../siteReceipts');
const levels = await import('../siteLevels');
const gate = await import('../actionGate');
const paneControl = await import('../paneControl');
const { toolDescriptor, parseSiteTool } = await import('../siteTools');

const ORIGIN = 'https://shop.example';
const MINE = 'site-tools:s1';

function offerMine(annotations: Record<string, unknown>, destructive = false) {
  const call = vi.fn(async (name: string) => ({ text: `ran ${name}` }));
  const tool = parseSiteTool(
    {
      name: 'find_orders',
      description: 'Looks up your recent orders on this shop.',
      code: 'return 1;',
      destructive,
    },
    { source: 'learned', at: 1 }
  )!;
  registry.setYourSiteTools(
    's1',
    MINE,
    'shop.example yours',
    [{ ...toolDescriptor(tool), annotations }],
    { call, cancel: vi.fn() },
    ORIGIN
  );
  return call;
}

const callMine = (callId = 'c1') =>
  registry.callYourSiteTool('s1', callId, 'find_orders', { year: 2026 });

async function nextPrompt() {
  await vi.waitFor(() => expect(gate.getApprovalPrompt('s1')).not.toBeNull());
  return gate.getApprovalPrompt('s1')!;
}

describe("the gate on the agent's own site tools", () => {
  beforeEach(() => {
    registry.resetPagesRegistryForTests();
    receipts.resetSiteReceiptsForTests();
    levels.resetSiteLevelsForTests();
    gate.resetActionGateForTests();
    // These calls stand for the agent's, in a turn the user started.
    paneControl.letAgentDrivePane('s1', 'turn');
  });

  it('never lets a tool read only, whatever it claims: refused below act_with_ok', async () => {
    levels.setOverallPrefs({ ceiling: 1 });
    const call = offerMine({ readOnlyHint: true });
    const result = await callMine();
    expect(result.isError).toBe(true);
    expect(result.text).toMatch(/act_with_ok/);
    expect(call).not.toHaveBeenCalled();
  });

  it("asks at act_with_ok, showing the agent's description and that it's the agent's own", async () => {
    const call = offerMine({ readOnlyHint: true });
    const pending = callMine();
    const prompt = await nextPrompt();
    expect(prompt.kind).toBe('actions');
    if (prompt.kind !== 'actions') return;
    expect(prompt.actions[0]).toMatchObject({
      tool: 'find_orders',
      yours: true,
      description: expect.stringContaining('Looks up your recent orders'),
      alwaysAsks: [],
    });
    prompt.answer('yes');
    expect(await pending).toEqual({ text: 'ran find_orders' });
    expect(call).toHaveBeenCalledOnce();
  });

  it('runs on its own at act_on_own, unless it may pay, post, send or delete', async () => {
    levels.setOverallPrefs({ ceiling: 4 });
    levels.changeLevel('s1', ORIGIN, 4, 'user');
    offerMine({ readOnlyHint: true });
    expect(await callMine()).toEqual({ text: 'ran find_orders' });

    registry.resetPagesRegistryForTests();
    offerMine({ destructiveHint: true }, true);
    const pending = callMine('c2');
    const prompt = await nextPrompt();
    expect(prompt.kind === 'actions' && prompt.actions[0].alwaysAsks).toEqual(['site']);
    prompt.answer('no');
    expect((await pending).isError).toBe(true);
  });

  it('shows the request a running tool makes beside the pane, as its own', async () => {
    levels.setOverallPrefs({ ceiling: 4 });
    levels.changeLevel('s1', ORIGIN, 4, 'user');
    let finish: (value: { text: string }) => void = () => {};
    registry.setYourSiteTools(
      's1',
      MINE,
      'shop.example yours',
      [{ name: 'find_orders', description: 'd', annotations: {} }],
      { call: () => new Promise((resolve) => (finish = resolve)), cancel: vi.fn() },
      ORIGIN
    );
    const pending = callMine('c9');
    await vi.waitFor(() => expect(registry.getPageActivity('s1')).toHaveLength(1));
    registry.noteSiteToolRequest('c9', { kind: 'read', host: 'api.shop.example', path: '/v1' });
    expect(registry.getPageActivity('s1')[0]).toMatchObject({
      tool: 'find_orders',
      yours: true,
      request: { kind: 'read', host: 'api.shop.example', path: '/v1' },
    });
    finish({ text: 'done' });
    await pending;
  });

  it('never offers your tools to the model as tools of their own: they run by name, still through the gate', async () => {
    const call = offerMine({});
    const pushed = (window.electron.pages.setTools as ReturnType<typeof vi.fn>).mock.calls.at(-1)!;
    expect(JSON.stringify(pushed[1])).not.toMatch(/find_orders/);

    const pending = registry.callYourSiteTool('s1', 'c9', 'find_orders', { year: 2026 });
    const prompt = await nextPrompt();
    expect(prompt.kind === 'actions' && prompt.actions[0]).toMatchObject({
      tool: 'find_orders',
      yours: true,
      description: 'Looks up your recent orders on this shop.',
    });
    prompt.answer('yes');
    expect((await pending).text).toBe('ran find_orders');
    expect(call).toHaveBeenCalledWith('find_orders', { year: 2026 }, 'c9');

    const unknown = await registry.callYourSiteTool('s1', 'c10', 'nope', {});
    expect(unknown.isError).toBe(true);
  });

  it('shows a run by name beside the pane as the tool itself, not as two actions', async () => {
    levels.setOverallPrefs({ ceiling: 4 });
    levels.changeLevel('s1', ORIGIN, 4, 'user');
    const call = vi.fn(() => new Promise<{ text: string }>(() => {}));
    registry.setYourSiteTools(
      's1',
      MINE,
      'shop.example yours',
      [{ name: 'find_orders', description: 'Looks up orders.', annotations: {} }],
      { call, cancel: vi.fn() },
      ORIGIN
    );
    registry.setPaneTools(
      's1',
      [{ name: 'webpane_tool_run', description: 'run', inputSchema: { type: 'object' } }],
      {
        call: (_name, args, callId) =>
          registry.callYourSiteTool('s1', `${callId}#tool`, String(args.name), {}),
        cancel: vi.fn(),
      }
    );
    void registry.handleCall(
      's1',
      'c1',
      'webpane_tool_run',
      { name: 'find_orders' },
      '__pane__:s1'
    );
    await vi.waitFor(() => expect(call).toHaveBeenCalled());
    const activity = registry.getPageActivity('s1');
    expect(activity).toHaveLength(1);
    expect(activity[0]).toMatchObject({ tool: 'find_orders', yours: true });
  });
});

describe("don't ask again for one of the agent's own tools", () => {
  const toolGrants = () => import('../toolGrants');
  const callAt = (revision: string | undefined, callId = 'c1') =>
    registry.callYourSiteTool('s1', callId, 'find_orders', { year: 2026 }, undefined, revision);

  beforeEach(async () => {
    registry.resetPagesRegistryForTests();
    receipts.resetSiteReceiptsForTests();
    levels.resetSiteLevelsForTests();
    gate.resetActionGateForTests();
    (await toolGrants()).resetToolGrantsForTests();
    localStorage.clear();
    paneControl.letAgentDrivePane('s1', 'turn');
  });

  it('offers it on the card, and once chosen runs that exact tool without asking again', async () => {
    const call = offerMine({});
    const first = callAt('rev-1');
    const prompt = await nextPrompt();
    expect(prompt.kind === 'actions' && prompt.offersAlways).toBe(true);
    prompt.answer('always');
    expect(await first).toEqual({ text: 'ran find_orders' });

    expect(await callAt('rev-1', 'c2')).toEqual({ text: 'ran find_orders' });
    expect(gate.getApprovalPrompt('s1')).toBeNull();
    expect(call).toHaveBeenCalledTimes(2);
    // Every run is still a receipt.
    expect(receipts.receiptsForOrigin(ORIGIN).filter((r) => r.tool === 'find_orders')).toHaveLength(
      2
    );
  });

  it('asks again once the tool has changed', async () => {
    offerMine({});
    const first = callAt('rev-1');
    (await nextPrompt()).answer('always');
    await first;

    const changed = callAt('rev-2', 'c2');
    const prompt = await nextPrompt();
    expect(prompt.kind === 'actions' && prompt.actions[0].tool).toBe('find_orders');
    prompt.answer('no');
    expect((await changed).isError).toBe(true);
  });

  it('a plain yes covers only that call', async () => {
    offerMine({});
    const first = callAt('rev-1');
    (await nextPrompt()).answer('yes');
    await first;
    const second = callAt('rev-1', 'c2');
    (await nextPrompt()).answer('no');
    expect((await second).isError).toBe(true);
  });

  it('never offers it, nor honours a stored grant, for a tool that may pay, post, send or delete', async () => {
    (await toolGrants()).grantTool(ORIGIN, 'find_orders', 'rev-1');
    const call = offerMine({ destructiveHint: true }, true);
    const pending = callAt('rev-1');
    const prompt = await nextPrompt();
    expect(prompt.kind === 'actions' && prompt.offersAlways).toBeFalsy();
    // A card that didn't offer it grants nothing beyond this call.
    prompt.answer('always');
    await pending;
    expect(call).toHaveBeenCalledOnce();
    const again = callAt('rev-1', 'c2');
    (await nextPrompt()).answer('no');
    expect((await again).isError).toBe(true);
  });

  it("still refuses where the user's limit is under act_with_ok", async () => {
    (await toolGrants()).grantTool(ORIGIN, 'find_orders', 'rev-1');
    levels.setOverallPrefs({ ceiling: 1 });
    const call = offerMine({});
    const result = await callAt('rev-1');
    expect(result.isError).toBe(true);
    expect(call).not.toHaveBeenCalled();
  });

  it('still holds off while the user has the pane', async () => {
    (await toolGrants()).grantTool(ORIGIN, 'find_orders', 'rev-1');
    const call = offerMine({});
    paneControl.takePaneFromAgent('s1', { kind: 'click', url: `${ORIGIN}/cart`, at: Date.now() });
    const result = await callAt('rev-1');
    expect(result.isError).toBe(true);
    expect(call).not.toHaveBeenCalled();
  });

  it('is not offered without a known revision, such as for a page tool or a call that names none', async () => {
    offerMine({});
    const pending = callAt(undefined);
    const prompt = await nextPrompt();
    expect(prompt.kind === 'actions' && prompt.offersAlways).toBeFalsy();
    prompt.answer('yes');
    await pending;
  });

  it('grants nothing when the call is stopped before the user answers', async () => {
    const call = offerMine({});
    const pending = callAt('rev-1');
    const prompt = await nextPrompt();
    registry.handleCancel('s1', 'c1');
    expect((await pending).isError).toBe(true);
    // A late press on the card that was taken down changes nothing.
    prompt.answer('always');
    expect((await toolGrants()).grantedTools(ORIGIN)).toEqual([]);
    expect(call).not.toHaveBeenCalled();
  });

  it('is kept per site and name, survives a restart, and can be revoked', async () => {
    const grants = await toolGrants();
    grants.grantTool(ORIGIN, 'find_orders', 'rev-1');
    expect(grants.hasToolGrant(ORIGIN, 'find_orders', 'rev-1')).toBe(true);
    expect(grants.hasToolGrant('https://other.example', 'find_orders', 'rev-1')).toBe(false);
    expect(grants.hasToolGrant(ORIGIN, 'find_orders', 'rev-2')).toBe(false);

    grants.resetToolGrantsForTests({ keepStorage: true });
    expect(grants.hasToolGrant(ORIGIN, 'find_orders', 'rev-1')).toBe(true);
    expect(grants.grantedTools(ORIGIN)).toEqual(['find_orders']);

    grants.revokeTool(ORIGIN, 'find_orders');
    expect(grants.hasToolGrant(ORIGIN, 'find_orders', 'rev-1')).toBe(false);
    grants.grantTool(ORIGIN, 'a', 'r');
    grants.grantTool(ORIGIN, 'b', 'r');
    grants.revokeSiteTools(ORIGIN);
    expect(grants.grantedTools(ORIGIN)).toEqual([]);
  });
});

describe("one of the agent's own tools saved as reading only", () => {
  const callReading = (revision: string | undefined, callId = 'c1') =>
    registry.callYourSiteTool(
      's1',
      callId,
      'find_orders',
      { year: 2026 },
      undefined,
      revision,
      true
    );

  beforeEach(() => {
    registry.resetPagesRegistryForTests();
    receipts.resetSiteReceiptsForTests();
    levels.resetSiteLevelsForTests();
    gate.resetActionGateForTests();
    paneControl.letAgentDrivePane('s1', 'turn');
  });

  it('runs without asking, at every level, and is still a receipt', async () => {
    levels.setOverallPrefs({ ceiling: 1 });
    const call = offerMine({});
    expect(await callReading('rev-1')).toEqual({ text: 'ran find_orders' });
    expect(gate.getApprovalPrompt('s1')).toBeNull();
    expect(call).toHaveBeenCalledOnce();
    expect(receipts.receiptsForOrigin(ORIGIN).map((r) => r.tool)).toEqual(['find_orders']);
  });

  it('runs while the user has the pane, since it changes nothing there', async () => {
    const call = offerMine({});
    paneControl.takePaneFromAgent('s1', { kind: 'click', url: `${ORIGIN}/cart`, at: Date.now() });
    expect(await callReading('rev-1')).toEqual({ text: 'ran find_orders' });
    expect(call).toHaveBeenCalledOnce();
  });

  it('is held like any action without the revision it was checked at', async () => {
    levels.setOverallPrefs({ ceiling: 1 });
    const call = offerMine({});
    expect((await callReading(undefined)).isError).toBe(true);
    expect(call).not.toHaveBeenCalled();
  });
});
