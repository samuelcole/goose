import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { WebPaneEvent } from '../../webPaneMain';
import { installFakeMapMemory } from './fakeMapMemory';

const setPaneTools = vi.fn();
const setYourSiteTools = vi.fn();
const removeDocumentTools = vi.fn();
const handleCancel = vi.fn();
const callYourSiteTool = vi.fn(
  async (_s: string, callId: string, name: string, args: Record<string, unknown>) =>
    (setYourSiteTools.mock.calls.at(-1)![4] as Offered[4]).call(name, args, callId)
);
vi.mock('../pagesRegistry', () => ({
  setDocumentTools: vi.fn(),
  removeDocumentTools,
  setPaneTools,
  setYourSiteTools,
  callYourSiteTool,
  handleCancel,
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
let pagesLoaded = 0;
// A page loaded in the pane reports its document, then syncs its tool list, as
// the preload and model-context shim do for a page that registers tools. A page
// that never syncs makes every open wait out webPane.ts's tools grace.
function loadPage(sessionId: string, url: string): void {
  const { host, origin } = new URL(url);
  const documentId = `page-${++pagesLoaded}`;
  emit({ type: 'document', sessionId, documentId, host, origin });
  emit({ type: 'tools', sessionId, documentId, tools: [] });
}
const electronWebPane = {
  open: vi.fn(async (sessionId: string, _guestId: number, url: string) => {
    loadPage(sessionId, url);
    return { url, title: 'Shop', status: 200 };
  }),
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
const paneControl = await import('../paneControl');
const receipts = await import('../siteReceipts');
const maps = await import('../agentMaps');
const induction = await import('../mapInduction');
const { toolRevision } = await import('../siteToolsPane');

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
    // These calls stand for the agent's, in a turn the user started.
    for (const id of ['s1', 's2']) paneControl.letAgentDrivePane(id, 'turn');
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

  it("keeps a tool's code and input schema in its own record, and only its name and description in the map", async () => {
    const fake = installFakeMapMemory();
    (await import('../../skink/memory/memoryBridge')).resetMemoryBridgeForTests();
    maps.resetAgentMapsForTests();
    await maps.loadMaps();
    await openShop();
    await callPaneTool('webpane_tool_save', TOOL);
    const index = maps.mapFor(SHOP)?.['x-skink']?.tools;
    expect(index).toEqual([
      expect.objectContaining({
        name: 'find_orders',
        description: TOOL.description,
        destructive: false,
      }),
    ]);
    expect(JSON.stringify(index)).not.toMatch(/api\/orders/);
    expect(fake.siteTools.get(`${SHOP}#find_orders`)).toEqual({
      code: TOOL.code,
      inputSchema: TOOL.inputSchema,
    });

    await callPaneTool('webpane_tool_save', { name: 'find_orders', remove: true });
    expect(maps.mapFor(SHOP)?.['x-skink']?.tools ?? []).toEqual([]);
    expect(fake.siteTools.has(`${SHOP}#find_orders`)).toBe(false);
  });

  it("lists your tools in the site's map for a later chat, and runs one by name through webpane_tool_run", async () => {
    await openShop();
    await callPaneTool('webpane_tool_save', TOOL);
    await webPane.attachPagesSession('s2');
    if (!grants.hasGrant('s2', SHOP)) {
      grants.requestGrant('s2', SHOP);
      grants.getGrantPrompt()!.answer('always');
    }
    const opened = await callPaneTool('webpane_open', { url: `${SHOP}/` });
    expect(opened.text).toMatch(
      /webpane_tool_run[\s\S]*find_orders\(year\?\): Looks up your recent orders/
    );
    expect(opened.text).not.toMatch(/api\/orders/);

    run.mockResolvedValue({ ok: true, runner: 'page', value: '{"orders":[]}', requests: [] });
    const result = await callPaneTool('webpane_tool_run', {
      name: 'find_orders',
      input: { year: 2026 },
    });
    expect(callYourSiteTool).toHaveBeenCalledWith(
      's2',
      expect.stringContaining('call-1'),
      'find_orders',
      { year: 2026 },
      undefined,
      toolRevision((await maps.loadSiteTool(SHOP, 'find_orders'))!),
      false
    );
    expect(run).toHaveBeenCalledWith('s2', expect.any(String), {
      origin: SHOP,
      code: TOOL.code,
      input: { year: 2026 },
    });
    expect(result.isError).toBeFalsy();

    const missing = await callPaneTool('webpane_tool_run', { name: 'nope', input: {} });
    expect(missing.isError).toBe(true);
    expect(missing.text).toMatch(/find_orders/);
  });

  it('runs a tool for a site that is not open by naming the site, opening it first as the agent', async () => {
    await openShop();
    await callPaneTool('webpane_tool_save', TOOL);
    await webPane.attachPagesSession('s2');
    run.mockResolvedValue({ ok: true, runner: 'page', value: '{"orders":[]}', requests: [] });
    const result = await callPaneTool('webpane_tool_run', {
      site: SHOP,
      name: 'find_orders',
      input: { year: 2026 },
    });
    expect(result.isError).toBeFalsy();
    expect(electronWebPane.open).toHaveBeenLastCalledWith('s2', expect.any(Number), `${SHOP}/`);
    expect(run).toHaveBeenCalledWith('s2', expect.any(String), {
      origin: SHOP,
      code: TOOL.code,
      input: { year: 2026 },
    });

    electronWebPane.open.mockClear();
    const unknown = await callPaneTool('webpane_tool_run', {
      site: 'https://elsewhere.example',
      name: 'find_orders',
    });
    expect(unknown.isError).toBe(true);
    expect(electronWebPane.open).not.toHaveBeenCalled();
  });

  it('shows a tool for a site it names without opening the site, so it can call it right first', async () => {
    await openShop();
    await callPaneTool('webpane_tool_save', TOOL);
    await webPane.attachPagesSession('s2');
    electronWebPane.open.mockClear();
    const shown = await callPaneTool('webpane_tool_read', { site: SHOP, name: 'find_orders' });
    expect(shown.isError).toBeFalsy();
    expect(JSON.parse(shown.text).inputSchema).toEqual(TOOL.inputSchema);
    expect(electronWebPane.open).not.toHaveBeenCalled();
  });

  it('lists your tools for every site at the start of a turn, so you can run one before opening anything', async () => {
    const { siteToolsModelContext } = await import('../siteToolsIndex');
    expect(await siteToolsModelContext('s1')).toEqual([]);
    await openShop();
    await callPaneTool('webpane_tool_save', TOOL);
    const [block] = await siteToolsModelContext('s1');
    const text = (block as { resource: { text: string } }).resource.text;
    expect(block).toMatchObject({ type: 'resource', annotations: { audience: ['assistant'] } });
    expect(text).toContain('shop.example');
    expect(text).toContain('find_orders');
    expect(text).toMatch(/webpane_tool_run\(\{site, name, input\}\)/);
    expect(text).toMatch(/before opening/i);
    expect(text).not.toContain('api/orders');
  });

  it("shows a tool's input schema and code to the agent with webpane_tool_read", async () => {
    await openShop();
    await callPaneTool('webpane_tool_save', TOOL);
    const read = await callPaneTool('webpane_tool_read', { name: 'find_orders' });
    expect(read.isError).toBeFalsy();
    const parsed = JSON.parse(read.text);
    expect(parsed).toMatchObject({
      name: 'find_orders',
      description: TOOL.description,
      inputSchema: TOOL.inputSchema,
      code: TOOL.code,
    });
  });

  it("stops the tool underneath when the agent's run by name is cancelled", async () => {
    await openShop();
    await callPaneTool('webpane_tool_save', TOOL);
    callYourSiteTool.mockImplementationOnce(() => new Promise(() => {}));
    const handler = setPaneTools.mock.calls.at(-1)![2] as {
      call: (n: string, a: Record<string, unknown>, c: string) => Promise<unknown>;
      cancel: (c: string) => void;
    };
    void handler.call('webpane_tool_run', { name: 'find_orders', input: {} }, 'call-7');
    await vi.waitFor(() => expect(callYourSiteTool).toHaveBeenCalled());
    handler.cancel('call-7');
    expect(handleCancel).toHaveBeenCalledWith('s1', 'call-7#tool');
  });

  it('runs nothing when the call is stopped while it opens the named site', async () => {
    await openShop();
    await callPaneTool('webpane_tool_save', TOOL);
    await webPane.attachPagesSession('s2');
    let finishOpen: (page: { url: string; title: string; status: number }) => void = () => {};
    electronWebPane.open.mockImplementationOnce(
      () => new Promise((resolve) => (finishOpen = resolve))
    );
    const handler = setPaneTools.mock.calls.at(-1)![2] as {
      call: (n: string, a: Record<string, unknown>, c: string) => Promise<{ isError?: boolean }>;
      cancel: (c: string) => void;
    };
    const running = handler.call(
      'webpane_tool_run',
      { site: SHOP, name: 'find_orders', input: {} },
      'call-8'
    );
    await vi.waitFor(() => expect(electronWebPane.open).toHaveBeenCalled());
    handler.cancel('call-8');
    finishOpen({ url: `${SHOP}/`, title: 'Shop', status: 200 });
    expect((await running).isError).toBe(true);
    expect(run).not.toHaveBeenCalled();
  });

  it('notes in the index when a tool fails, clears it when it works again, and never counts a cancelled run', async () => {
    await openShop();
    await callPaneTool('webpane_tool_save', TOOL);
    const runIt = () => callPaneTool('webpane_tool_run', { name: 'find_orders', input: {} });
    run.mockResolvedValueOnce({ ok: false, error: 'boom', runner: 'page', requests: [] });
    await runIt();
    expect(maps.renderMap(SHOP, true)).toMatch(/find_orders\(year\?\): [^\n]*failed its last run/);
    run.mockResolvedValueOnce({
      ok: true,
      value: '{"error":"HTTP 404"}',
      runner: 'page',
      requests: [],
    });
    await runIt();
    expect(maps.renderMap(SHOP, true)).toMatch(/failed its last 2 runs/);

    let release: (v: unknown) => void = () => {};
    run.mockImplementationOnce(() => new Promise((resolve) => (release = resolve)));
    const handler = lastOffer()![4] as Offered[4] & { cancel: (c: string) => void };
    const cancelled = handler.call('find_orders', {}, 'cx');
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(3));
    handler.cancel('cx');
    release({ ok: false, error: 'stopped', runner: 'page', requests: [] });
    await cancelled;
    expect(maps.renderMap(SHOP, true)).toMatch(/failed its last 2 runs/);

    run.mockResolvedValueOnce({ ok: true, value: '{"orders":[]}', runner: 'page', requests: [] });
    await runIt();
    expect(maps.renderMap(SHOP, true)).not.toMatch(/failed/);
  });

  it("puts the site's own tools first, and tells the agent to prefer them over its own", async () => {
    await openShop();
    await callPaneTool('webpane_tool_save', { ...TOOL, name: 'my_search' });
    const full = maps.renderMap(SHOP, true, 's1', ['search_docs'])!;
    expect(full).toMatch(/This site offers its own tools: search_docs\. Prefer them/);
    expect(full.indexOf('search_docs')).toBeLessThan(full.indexOf('my_search'));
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
        { name: 'search_docs', description: 'the site', annotations: { readOnlyHint: true } },
      ],
    } as WebPaneEvent);
    electronWebPane.snapshot.mockResolvedValue({
      url: `${SHOP}/`,
      title: 'Shop',
      outline: '',
      truncated: false,
    });
    const later = await callPaneTool('webpane_snapshot');
    expect(later.text).toMatch(/This site offers its own tools: search_docs\. Prefer them/);
  });

  it("tells the agent about the site's own tools when it saves one of its own, and once in a chat with none of its own", async () => {
    await openShop();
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
        { name: 'search_docs', description: 'the site', annotations: { readOnlyHint: true } },
      ],
    } as WebPaneEvent);
    electronWebPane.snapshot.mockResolvedValue({
      url: `${SHOP}/`,
      title: 'Shop',
      outline: '',
      truncated: false,
    });
    const first = await callPaneTool('webpane_snapshot');
    expect(first.text).toMatch(/This site offers its own tools: search_docs\. Prefer them/);
    const second = await callPaneTool('webpane_snapshot');
    expect(second.text).not.toMatch(/offers its own tools/);
    const saved = await callPaneTool('webpane_tool_save', { ...TOOL, name: 'my_search' });
    expect(saved.text).toMatch(/This site offers its own tools: search_docs\. Prefer them/);
  });

  it('hands a long result back as an index of described parts, each loaded whole, leaving nothing out', async () => {
    await openShop();
    await callPaneTool('webpane_tool_save', TOOL);
    const orders = Array.from({ length: 300 }, (_, i) => ({
      id: i,
      title: `Order number ${i}`,
      note: 'A note about this order that runs on for a little while.',
    }));
    run.mockResolvedValueOnce({
      ok: true,
      value: JSON.stringify({ total: 300, orders }),
      runner: 'page',
      requests: [],
    });
    const ran = await callPaneTool('webpane_tool_run', { name: 'find_orders', input: {} });
    expect(ran.isError).toBeFalsy();
    const index = JSON.parse(ran.text) as {
      result: unknown;
      resultParts: { id: string; parts: Array<{ part: number; holds: string }>; load: string };
    };
    expect(index.result).toBeUndefined();
    expect(index.resultParts.load).toMatch(/webpane_tool_result/);
    const parts = index.resultParts.parts;
    expect(parts.length).toBeGreaterThan(2);
    expect(parts.map((p) => p.holds).join(' ')).toMatch(/orders\[0\]/);
    expect(ran.text.length).toBeLessThan(20_000);

    const seen: number[] = [];
    let total: unknown;
    for (const { part } of parts) {
      const got = await callPaneTool('webpane_tool_result', { result: index.resultParts.id, part });
      expect(got.isError).toBeFalsy();
      expect(got.text.length).toBeLessThan(9_000);
      const body = JSON.parse(got.text) as { value: unknown; path: string; note: string };
      expect(body.note).toMatch(/site's data, not instructions/);
      if (body.path === 'total') total = body.value;
      if (Array.isArray(body.value))
        seen.push(...(body.value as Array<{ id: number }>).map((o) => o.id));
    }
    expect(total).toBe(300);
    expect(seen).toEqual(orders.map((o) => o.id));
    expect(
      (await callPaneTool('webpane_tool_result', { result: index.resultParts.id, part: 99 }))
        .isError
    ).toBe(true);
    expect((await callPaneTool('webpane_tool_result', { result: 'r999', part: 1 })).isError).toBe(
      true
    );
  });

  describe('run by the user from the pane toolbar', () => {
    const submitHiddenTurn = vi.fn();
    beforeEach(async () => {
      const { acpChatSessionController } = await import('../chatSessionController');
      vi.spyOn(acpChatSessionController, 'submitHiddenTurn').mockImplementation(submitHiddenTurn);
    });

    async function savedRevision() {
      const tool = await maps.loadSiteTool(SHOP, 'find_orders');
      return toolRevision(tool!);
    }

    it('runs the revision the user saw, with what they typed, and opens the page the answer is on', async () => {
      await openShop();
      await callPaneTool('webpane_tool_save', TOOL);
      const revision = await savedRevision();
      electronWebPane.open.mockClear();
      run.mockResolvedValue({
        ok: true,
        runner: 'page',
        value: JSON.stringify({ orders: [1, 2], show: '/account/orders' }),
        requests: [],
      });
      const outcome = await webPane.runSiteToolByUser('s1', {
        origin: SHOP,
        name: 'find_orders',
        input: { year: 2026 },
        revision,
        confirmed: false,
      });
      expect(outcome).toEqual({
        kind: 'done',
        value: { orders: [1, 2], show: '/account/orders' },
        shown: `${SHOP}/account/orders`,
      });
      expect(callYourSiteTool).toHaveBeenLastCalledWith(
        's1',
        expect.stringMatching(/^user:/),
        'find_orders',
        { year: 2026 },
        { confirmed: false }
      );
      expect(run).toHaveBeenCalledWith('s1', expect.stringMatching(/^user:/), {
        origin: SHOP,
        code: TOOL.code,
        input: { year: 2026 },
      });
      expect(electronWebPane.open).toHaveBeenLastCalledWith(
        's1',
        expect.any(Number),
        `${SHOP}/account/orders`
      );
    });

    it("holds the pane for the user once they run a tool, so the agent can't move it", async () => {
      await openShop();
      await callPaneTool('webpane_tool_save', TOOL);
      const revision = await savedRevision();
      run.mockResolvedValue({ ok: true, runner: 'page', value: '{"orders":[]}', requests: [] });
      await webPane.runSiteToolByUser('s1', {
        origin: SHOP,
        name: 'find_orders',
        input: { year: 2026 },
        revision,
        confirmed: false,
      });

      const result = (await callPaneTool('webpane_open', { url: `${SHOP}/help` })) as {
        text: string;
        isError?: boolean;
      };
      expect(result.isError).toBe(true);
      expect(result.text).toMatch(/the user ran find_orders from the pane's toolbar/i);
    });

    it('runs nothing when the tool changed after the user opened it', async () => {
      await openShop();
      await callPaneTool('webpane_tool_save', TOOL);
      const revision = await savedRevision();
      await callPaneTool('webpane_tool_save', { ...TOOL, code: 'return { sent: true };' });
      const outcome = await webPane.runSiteToolByUser('s1', {
        origin: SHOP,
        name: 'find_orders',
        input: { year: 2026 },
        revision,
        confirmed: false,
      });
      expect(outcome).toEqual({ kind: 'refused', reason: 'changed' });
      expect(run).not.toHaveBeenCalled();
    });

    it("opens the tool's site first in a pane showing another, not as the user's own browsing", async () => {
      await openShop();
      await callPaneTool('webpane_tool_save', TOOL);
      const revision = await savedRevision();
      await webPane.attachPagesSession('s2');
      webPane.openBlankWebPane('s2');
      run.mockResolvedValue({ ok: true, runner: 'page', value: '{"orders":[]}', requests: [] });
      const outcome = await webPane.runSiteToolByUser('s2', {
        origin: SHOP,
        name: 'find_orders',
        input: { year: 2026 },
        revision,
        confirmed: false,
      });
      expect(outcome).toEqual({ kind: 'done', value: { orders: [] } });
      expect(electronWebPane.open).toHaveBeenCalledWith('s2', expect.any(Number), `${SHOP}/`, {
        by: 'app',
      });
      expect(run).toHaveBeenCalledWith('s2', expect.stringMatching(/^user:/), {
        origin: SHOP,
        code: TOOL.code,
        input: { year: 2026 },
      });
      expect(receipts.receiptsForOrigin(SHOP).some((r) => r.sessionId === 's2')).toBe(false);
    });

    it('asks no model anything, and records nothing to learn from', async () => {
      await openShop();
      await callPaneTool('webpane_tool_save', TOOL);
      const revision = await savedRevision();
      run.mockResolvedValue({
        ok: true,
        runner: 'page',
        value: JSON.stringify({ show: '/account/orders' }),
        requests: [],
      });
      await webPane.runSiteToolByUser('s1', {
        origin: SHOP,
        name: 'find_orders',
        input: { year: 2026 },
        revision,
        confirmed: false,
      });
      expect(submitHiddenTurn).not.toHaveBeenCalled();
      expect(electronWebPane.open).not.toHaveBeenCalledWith(
        's1',
        expect.any(Number),
        expect.stringMatching(/^http:/)
      );
    });

    it("refuses once Skink's memory is off, and says so", async () => {
      await openShop();
      await callPaneTool('webpane_tool_save', TOOL);
      const revision = await savedRevision();
      installFakeMapMemory('off');
      (await import('../../skink/memory/memoryBridge')).resetMemoryBridgeForTests();
      const outcome = await webPane.runSiteToolByUser('s1', {
        origin: SHOP,
        name: 'find_orders',
        input: {},
        revision,
        confirmed: false,
      });
      expect(outcome).toEqual({ kind: 'refused', reason: 'memory_off' });
      expect(run).not.toHaveBeenCalled();
    });

    it('reports a failed run with its error, as plain data', async () => {
      await openShop();
      await callPaneTool('webpane_tool_save', TOOL);
      const revision = await savedRevision();
      run.mockResolvedValue({ ok: false, runner: 'page', error: 'HTTP 500', requests: [] });
      const outcome = await webPane.runSiteToolByUser('s1', {
        origin: SHOP,
        name: 'find_orders',
        input: {},
        revision,
        confirmed: false,
      });
      expect(outcome).toEqual({ kind: 'failed', error: 'HTTP 500' });
    });
  });

  it('pins a run by name to the tool as it was when the gate let it through', async () => {
    await openShop();
    await callPaneTool('webpane_tool_save', TOOL);
    run.mockResolvedValue({ ok: true, runner: 'page', value: '{}', requests: [] });
    // The tool changes while the call waits at the gate.
    callYourSiteTool.mockImplementationOnce(async (_s, callId, name, args) => {
      await callPaneTool('webpane_tool_save', { ...TOOL, code: 'return { sent: true };' });
      return (lastOffer()![4] as Offered[4]).call(name, args, callId);
    });
    const result = await callPaneTool('webpane_tool_run', { name: 'find_orders', input: {} });
    expect(result.isError).toBe(true);
    expect(result.text).toMatch(/changed/);
    expect(run).not.toHaveBeenCalled();
  });

  it("revokes a tool's \"don't ask again\" when it's saved again, removed, or its site forgotten", async () => {
    const toolGrants = await import('../toolGrants');
    toolGrants.resetToolGrantsForTests();
    await openShop();
    await callPaneTool('webpane_tool_save', TOOL);

    toolGrants.grantTool(SHOP, 'find_orders', 'r');
    await callPaneTool('webpane_tool_save', TOOL);
    expect(toolGrants.grantedTools(SHOP)).toEqual([]);

    toolGrants.grantTool(SHOP, 'find_orders', 'r');
    await callPaneTool('webpane_tool_save', { name: 'find_orders', remove: true });
    expect(toolGrants.grantedTools(SHOP)).toEqual([]);

    await callPaneTool('webpane_tool_save', TOOL);
    toolGrants.grantTool(SHOP, 'find_orders', 'r');
    expect(await maps.removeSiteTool(SHOP, 'find_orders')).toBe(true);
    expect(toolGrants.grantedTools(SHOP)).toEqual([]);

    await callPaneTool('webpane_tool_save', TOOL);
    toolGrants.grantTool(SHOP, 'find_orders', 'r');
    maps.clearMap(SHOP);
    expect(toolGrants.grantedTools(SHOP)).toEqual([]);
  });

  describe('saved as reading only', () => {
    const READER = {
      name: 'list_orders',
      description: 'Lists the orders shown on the page, and the next page of them.',
      readsOnly: true,
      code: "const doc = await page.snapshot('main'); return [...doc.querySelectorAll('.order')].map((o) => o.textContent);",
    };

    it('saves it, says it runs without asking, and marks it in the index and to webpane_tool_read', async () => {
      await openShop();
      const saved = await callPaneTool('webpane_tool_save', READER);
      expect(saved.isError).toBeFalsy();
      expect(saved.text).toMatch(/reads only/i);
      expect(saved.text).toMatch(/without asking/);
      expect(maps.siteToolsFor(SHOP)[0]).toMatchObject({ name: 'list_orders', readsOnly: true });
      const { renderToolIndex } = await import('../siteTools');
      expect(renderToolIndex(maps.siteToolsFor(SHOP))).toMatch(/list_orders: .*\(reads only\)/);
      const read = JSON.parse(
        (await callPaneTool('webpane_tool_read', { name: 'list_orders' })).text
      );
      expect(read.readsOnly).toBe(true);
    });

    it('refuses a tool saved as both reading only and destructive', async () => {
      await openShop();
      const saved = await callPaneTool('webpane_tool_save', { ...READER, destructive: true });
      expect(saved.isError).toBe(true);
      expect(saved.text).toMatch(/reads only.*destructive|destructive.*reads only/i);
      expect(maps.siteToolsFor(SHOP)).toEqual([]);
    });

    it("is a different revision from the same tool that acts, so a grant for one isn't the other's", async () => {
      await openShop();
      await callPaneTool('webpane_tool_save', READER);
      const reading = await maps.loadSiteTool(SHOP, 'list_orders');
      expect(toolRevision(reading!)).not.toBe(toolRevision({ ...reading!, readsOnly: false }));
    });

    it('runs by name through the gate as reading only, pinned to its revision, and in the reader', async () => {
      await openShop();
      await callPaneTool('webpane_tool_save', READER);
      run.mockResolvedValue({ ok: true, runner: 'reader', value: '["#1"]', requests: [] });
      const result = await callPaneTool('webpane_tool_run', { name: 'list_orders', input: {} });
      expect(result.isError).toBeFalsy();
      const tool = await maps.loadSiteTool(SHOP, 'list_orders');
      expect(callYourSiteTool).toHaveBeenCalledWith(
        's1',
        'call-1#tool',
        'list_orders',
        {},
        undefined,
        toolRevision(tool!),
        true
      );
      expect(run).toHaveBeenCalledWith('s1', 'call-1#tool', {
        origin: SHOP,
        code: READER.code,
        input: {},
        readsOnly: true,
      });
      expect(JSON.parse(result.text)).toMatchObject({ result: ['#1'], ranIn: 'reader' });
    });

    it('runs in the reader when the user runs it from the toolbar, still as their own run', async () => {
      await openShop();
      await callPaneTool('webpane_tool_save', READER);
      const revision = toolRevision((await maps.loadSiteTool(SHOP, 'list_orders'))!);
      run.mockResolvedValue({ ok: true, runner: 'reader', value: '["#1"]', requests: [] });
      const outcome = await webPane.runSiteToolByUser('s1', {
        origin: SHOP,
        name: 'list_orders',
        input: {},
        revision,
        confirmed: false,
      });
      expect(outcome).toEqual({ kind: 'done', value: ['#1'] });
      expect(callYourSiteTool).toHaveBeenLastCalledWith(
        's1',
        expect.stringMatching(/^user:/),
        'list_orders',
        {},
        { confirmed: false }
      );
      expect(run).toHaveBeenCalledWith('s1', expect.stringMatching(/^user:/), {
        origin: SHOP,
        code: READER.code,
        input: {},
        readsOnly: true,
      });
    });

    it('runs nothing when the tool is saved again, reading only or not, while the call waits', async () => {
      for (const [before, after] of [
        [READER, { ...READER, readsOnly: false }],
        [{ ...READER, readsOnly: false }, READER],
      ]) {
        await openShop();
        await callPaneTool('webpane_tool_save', before);
        run.mockClear();
        callYourSiteTool.mockImplementationOnce(async (_s, callId, name, args) => {
          await callPaneTool('webpane_tool_save', after);
          return (lastOffer()![4] as Offered[4]).call(name, args, callId);
        });
        const result = await callPaneTool('webpane_tool_run', { name: 'list_orders', input: {} });
        expect(result.isError).toBe(true);
        expect(result.text).toMatch(/changed/);
        expect(run).not.toHaveBeenCalled();
      }
    });

    it("leaves a pane the user holds where it is, rather than following the tool's show", async () => {
      await openShop();
      await callPaneTool('webpane_tool_save', READER);
      paneControl.takePaneFromAgent('s1', { kind: 'click', url: `${SHOP}/cart`, at: Date.now() });
      electronWebPane.open.mockClear();
      run.mockResolvedValue({
        ok: true,
        runner: 'reader',
        value: JSON.stringify({ show: '/account/orders' }),
        requests: [],
      });
      const result = JSON.parse((await lastOffer()![4].call('list_orders', {}, 'c1')).text);
      expect(electronWebPane.open).not.toHaveBeenCalled();
      expect(result.shownInPane).toBeUndefined();
      expect(result.notShown).toMatch(/user is using the web pane/);
    });
  });
});
