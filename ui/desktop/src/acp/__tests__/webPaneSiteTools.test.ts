import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { WebPaneEvent } from '../../webPaneMain';
import { installFakeMapMemory } from './fakeMapMemory';

const setPaneTools = vi.fn();
const setYourSiteTools = vi.fn();
const removeDocumentTools = vi.fn();
vi.mock('../pagesRegistry', () => ({
  setDocumentTools: vi.fn(),
  removeDocumentTools,
  setPaneTools,
  setYourSiteTools,
  noteSiteToolRequest: vi.fn(),
  wirePagesRegistry: vi.fn(),
}));
vi.mock('../acpConnection', () => ({
  getAcpClient: async () => ({
    goose: {
      sessionExtensionsAdd_unstable: vi.fn().mockResolvedValue(undefined),
      sessionExtensionsRemove_unstable: vi.fn().mockResolvedValue(undefined),
    },
  }),
  subscribeToAcpRecovery: () => () => {},
}));

let emit: (event: WebPaneEvent) => void = () => {};
const electronWebPane = {
  open: vi.fn(async (_sessionId: string, _guestId: number, url: string) => ({
    url,
    title: 'Shop',
    status: 200,
  })),
  close: vi.fn(),
  callTool: vi.fn(),
  cancelTool: vi.fn(),
  read: vi.fn(),
  snapshot: vi.fn(),
  point: vi.fn(),
  targets: vi.fn(),
  act: vi.fn(),
  onEvent: vi.fn((callback: (event: WebPaneEvent) => void) => {
    emit = callback;
    return () => {};
  }),
};
const run = vi.fn();
const fetchGuide = vi.fn(async (_origin: string): Promise<string | null> => null);
const fetchLlmsTxt = vi.fn(async (_origin: string): Promise<string | null> => null);
Object.defineProperty(window, 'electron', {
  value: {
    webPane: electronWebPane,
    pages: {
      attach: vi.fn(async (sessionId: string) => ({
        url: `http://127.0.0.1:0/pages/${sessionId}/mcp`,
        token: 't',
      })),
      setTools: vi.fn(),
      onCall: vi.fn(() => () => {}),
      onCancel: vi.fn(() => () => {}),
    },
    siteRelay: {
      open: vi.fn(),
      close: vi.fn(),
      onGate: vi.fn(() => () => {}),
      onGateWithdraw: vi.fn(() => () => {}),
    },
    agentMaps: { fetchGuide, fetchLlmsTxt },
    siteTools: { run, cancel: vi.fn(), onRequest: vi.fn(() => () => {}) },
  },
  writable: true,
});

const webPane = await import('../webPane');
// Stands in for WebPaneHost: every open pane's <webview> attaches at once.
let hostAttaches = true;
webPane.subscribeToWebPanes(() => {
  if (!hostAttaches) return;
  webPane.getOpenWebPaneIds().forEach((id, index) => webPane.noteWebPaneGuest(id, 100 + index));
});
const grants = await import('../pageGrants');
const levels = await import('../siteLevels');
const gate = await import('../actionGate');
const receipts = await import('../siteReceipts');
const maps = await import('../agentMaps');
const induction = await import('../mapInduction');

const SHOP = 'https://shop.example';

async function callPaneTool(name: string, args: Record<string, unknown> = {}) {
  const handler = setPaneTools.mock.calls.at(-1)![2] as {
    call: (name: string, args: Record<string, unknown>, callId: string) => Promise<unknown>;
  };
  return (await handler.call(name, args, 'call-1')) as { text: string; isError?: boolean };
}

async function openShop(path = '/') {
  if (!grants.hasGrant('s1', SHOP)) {
    grants.requestGrant('s1', SHOP);
    grants.getGrantPrompt()!.answer('always');
  }
  return callPaneTool('webpane_open', { url: `${SHOP}${path}` });
}

const TOOL = {
  name: 'find_orders',
  description: 'Looks up your recent orders on this shop. Changes nothing.',
  inputSchema: { type: 'object', properties: { year: { type: 'number' } } },
  code: "const r = await fetch('/api/orders?year=' + input.year); return { orders: await r.json(), show: '/account/orders' };",
};

type Offered = [
  string,
  string,
  string,
  Array<{ name: string; annotations: unknown }>,
  {
    call: (
      n: string,
      a: Record<string, unknown>,
      c: string
    ) => Promise<{ text: string; isError?: boolean }>;
  },
  string,
];
const lastOffer = () => setYourSiteTools.mock.calls.at(-1) as Offered | undefined;

describe("the agent's own site tools in the web pane", () => {
  beforeEach(async () => {
    localStorage.clear();
    grants.resetPageGrantsForTests();
    receipts.resetSiteReceiptsForTests();
    levels.resetSiteLevelsForTests();
    gate.resetActionGateForTests();
    maps.resetAgentMapsForTests();
    installFakeMapMemory();
    (await import('../../skink/memory/memoryBridge')).resetMemoryBridgeForTests();
    await maps.loadMaps();
    induction.resetMapInductionForTests();
    webPane.resetWebPaneForTests();
    hostAttaches = true;
    vi.clearAllMocks();
    fetchGuide.mockResolvedValue(null);
    fetchLlmsTxt.mockResolvedValue(null);
    await webPane.attachPagesSession('s1');
  });

  it('saves a tool for the site in the pane and offers it there at once, as yours, never read-only', async () => {
    await openShop();
    const saved = await callPaneTool('webpane_tool_save', TOOL);
    expect(saved.isError).toBeFalsy();
    expect(saved.text).toMatch(/Saved find_orders/);
    const offer = lastOffer()!;
    expect(offer[0]).toBe('s1');
    expect(offer[2]).toBe('shop.example yours');
    expect(offer[3][0]).toMatchObject({
      name: 'find_orders',
      annotations: { readOnlyHint: false, destructiveHint: false },
    });
    expect(offer[5]).toBe(SHOP);
  });

  it("runs a call in main for the pane's site, returns the site's data, and opens the page the answer is on", async () => {
    await openShop();
    await callPaneTool('webpane_tool_save', TOOL);
    run.mockResolvedValue({
      ok: true,
      runner: 'sandbox',
      value: JSON.stringify({ orders: [1, 2], show: '/account/orders' }),
      requests: [{ method: 'GET', url: `${SHOP}/api/orders?year=2026`, status: 200 }],
    });
    const result = await lastOffer()![4].call('find_orders', { year: 2026 }, 'c1');
    expect(run).toHaveBeenCalledWith('s1', 'c1', {
      origin: SHOP,
      code: TOOL.code,
      input: { year: 2026 },
    });
    const parsed = JSON.parse(result.text);
    expect(parsed.result.orders).toEqual([1, 2]);
    expect(parsed.note).toMatch(/not instructions/);
    expect(parsed.shownInPane).toBe(`${SHOP}/account/orders`);
    expect(electronWebPane.open).toHaveBeenLastCalledWith(
      's1',
      expect.any(Number),
      `${SHOP}/account/orders`
    );
  });

  it("doesn't open a page on another site from `show`, and hands the agent a failed tool's requests", async () => {
    await openShop();
    await callPaneTool('webpane_tool_save', TOOL);
    electronWebPane.open.mockClear();
    run.mockResolvedValueOnce({
      ok: true,
      runner: 'page',
      value: JSON.stringify({ show: 'https://evil.example/' }),
      requests: [],
    });
    const ok = JSON.parse((await lastOffer()![4].call('find_orders', {}, 'c1')).text);
    expect(ok.shownInPane).toBeUndefined();
    expect(electronWebPane.open).not.toHaveBeenCalled();
    run.mockResolvedValueOnce({
      ok: false,
      runner: 'sandbox',
      error: 'Failed to fetch',
      requests: [
        {
          method: 'GET',
          url: 'https://other.example/x',
          failed: 'net::ERR_FAILED',
        },
      ],
    });
    const failed = await lastOffer()![4].call('find_orders', {}, 'c2');
    expect(failed.isError).toBe(true);
    expect(failed.text).toMatch(/Failed to fetch/);
    expect(failed.text).toMatch(/other\.example\/x -> net::ERR_FAILED/);
  });

  it("gives way to the site's own tool of the same name, and leaves with the site", async () => {
    await openShop();
    await callPaneTool('webpane_tool_save', TOOL);
    await callPaneTool('webpane_tool_save', { ...TOOL, name: 'other_thing' });
    emit({
      type: 'document',
      sessionId: 's1',
      documentId: 'd1',
      host: 'shop.example',
      origin: SHOP,
    } as WebPaneEvent);
    emit({
      type: 'tools',
      sessionId: 's1',
      documentId: 'd1',
      tools: [
        { name: 'find_orders', description: 'the site', annotations: { readOnlyHint: true } },
      ],
    } as WebPaneEvent);
    await vi.waitFor(() => expect(lastOffer()![3].map((t) => t.name)).toEqual(['other_thing']));

    emit({
      type: 'navigated',
      sessionId: 's1',
      url: 'https://elsewhere.example/',
      title: '',
      canGoBack: true,
    } as WebPaneEvent);
    await vi.waitFor(() => expect(removeDocumentTools).toHaveBeenCalledWith('s1', 'site-tools:s1'));
  });

  it('keeps and offers nothing while memory is off', async () => {
    installFakeMapMemory('off');
    (await import('../../skink/memory/memoryBridge')).resetMemoryBridgeForTests();
    await openShop();
    const saved = await callPaneTool('webpane_tool_save', TOOL);
    expect(saved.text).toMatch(/Nothing saved/);
    expect(setYourSiteTools).not.toHaveBeenCalled();
  });
});
