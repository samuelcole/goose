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

const runAsUser = (callId = 'u1', confirmed = false) =>
  registry.callYourSiteTool('s1', callId, 'find_orders', { year: 2026 }, { confirmed });

describe('the user running one of their agent-made site tools', () => {
  beforeEach(() => {
    registry.resetPagesRegistryForTests();
    receipts.resetSiteReceiptsForTests();
    levels.resetSiteLevelsForTests();
    gate.resetActionGateForTests();
    // These calls stand for the agent's, in a turn the user started.
    paneControl.letAgentDrivePane('s1', 'turn');
  });

  it('runs at once at "Act with my OK": pressing Run is the yes for this call', async () => {
    const call = offerMine({ destructiveHint: false });
    expect(await runAsUser()).toEqual({ text: 'ran find_orders' });
    expect(gate.getApprovalPrompt('s1')).toBeNull();
    expect(call).toHaveBeenCalledWith('find_orders', { year: 2026 }, 'u1');
  });

  it("still refuses below the site's limit, whatever the tool claims, and runs nothing", async () => {
    levels.setOverallPrefs({ ceiling: 2 });
    const call = offerMine({ readOnlyHint: true, destructiveHint: false });
    const result = await runAsUser();
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toEqual({ userRun: { kind: 'refused', reason: 'limit' } });
    expect(call).not.toHaveBeenCalled();
  });

  it("follows the user's limit for the site, not the agent's level in this chat", async () => {
    levels.changeLevel('s1', ORIGIN, 1, 'agent', 'just reading');
    const call = offerMine({ destructiveHint: false });
    expect(await runAsUser()).toEqual({ text: 'ran find_orders' });
    expect(call).toHaveBeenCalledOnce();
  });

  it('runs a tool that can change things only once the user has confirmed that too', async () => {
    levels.setOverallPrefs({ ceiling: 4 });
    levels.changeLevel('s1', ORIGIN, 4, 'user');
    const call = offerMine({ destructiveHint: true }, true);
    const unconfirmed = await runAsUser('u1', false);
    expect(unconfirmed.structuredContent).toEqual({
      userRun: { kind: 'refused', reason: 'confirm' },
    });
    expect(call).not.toHaveBeenCalled();
    expect(await runAsUser('u2', true)).toEqual({ text: 'ran find_orders' });
    expect(gate.getApprovalPrompt('s1')).toBeNull();
  });

  it('records that the user ran it and the agent made it', async () => {
    offerMine({ destructiveHint: false });
    await runAsUser('u7');
    expect(receipts.receiptsForOrigin(ORIGIN)[0]).toMatchObject({
      tool: 'find_orders',
      received: { year: 2026 },
      ranBy: 'user',
      madeBy: 'agent',
    });
  });

  it("marks the agent's own runs as made by the agent, and not as the user's", async () => {
    levels.setOverallPrefs({ ceiling: 4 });
    levels.changeLevel('s1', ORIGIN, 4, 'user');
    offerMine({ destructiveHint: false });
    await registry.callYourSiteTool('s1', 'c1', 'find_orders', {});
    const receipt = receipts.receiptsForOrigin(ORIGIN)[0];
    expect(receipt.madeBy).toBe('agent');
    expect(receipt.ranBy).toBeUndefined();
  });

  it('keeps who ran it across a restart', async () => {
    offerMine({ destructiveHint: false });
    await runAsUser('u8');
    receipts.reloadSiteReceiptsForTests();
    expect(receipts.receiptsForOrigin(ORIGIN)[0]).toMatchObject({
      ranBy: 'user',
      madeBy: 'agent',
    });
  });

  it("shows the run beside the pane as the user's", async () => {
    let finish: (value: { text: string }) => void = () => {};
    registry.setYourSiteTools(
      's1',
      MINE,
      'shop.example yours',
      [{ name: 'find_orders', description: 'd', annotations: { destructiveHint: false } }],
      { call: () => new Promise((resolve) => (finish = resolve)), cancel: vi.fn() },
      ORIGIN
    );
    const pending = runAsUser('u9');
    await vi.waitFor(() => expect(registry.getPageActivity('s1')).toHaveLength(1));
    expect(registry.getPageActivity('s1')[0]).toMatchObject({
      tool: 'find_orders',
      yours: true,
      byUser: true,
    });
    finish({ text: 'done' });
    await pending;
  });

  it("can't run a page's own tool as the user's", async () => {
    registry.setDocumentTools(
      's1',
      'doc-1',
      'shop.example',
      [{ name: 'find_orders', description: 'site', annotations: { destructiveHint: false } }],
      { call: vi.fn(), cancel: vi.fn() },
      ORIGIN
    );
    const result = await runAsUser();
    expect(result.isError).toBe(true);
  });
});
