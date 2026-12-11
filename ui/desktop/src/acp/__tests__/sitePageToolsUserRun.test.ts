import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PageToolDescriptor } from '../pageTool';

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

const ORIGIN = 'https://shop.example';
const DOC = 'doc-1';

const searchTool: PageToolDescriptor = {
  name: 'search_products',
  description: 'Searches the shop.',
  inputSchema: { type: 'object', properties: { query: { type: 'string' } } },
  annotations: { readOnlyHint: true },
};

type PageResult = { text: string; isError?: boolean; structuredContent?: Record<string, unknown> };

function offerPage(
  tools: PageToolDescriptor[] = [searchTool],
  answer: (name: string) => Promise<PageResult> = async (name) => ({ text: `ran ${name}` })
) {
  const call = vi.fn(answer);
  registry.setDocumentTools(
    's1',
    DOC,
    'shop.example page',
    tools,
    { call, cancel: vi.fn() },
    ORIGIN
  );
  return call;
}

const runAsUser = (
  overrides: Partial<{
    documentId: string;
    name: string;
    revision: string;
    confirmed: boolean;
    callId: string;
    tool: PageToolDescriptor;
  }> = {}
) => {
  const tool = overrides.tool ?? searchTool;
  return registry.runPageToolAsUser('s1', overrides.callId ?? 'u1', {
    documentId: overrides.documentId ?? DOC,
    name: overrides.name ?? tool.name,
    input: { query: 'boots' },
    revision: overrides.revision ?? registry.pageToolRevision(tool),
    confirmed: overrides.confirmed ?? false,
  });
};

describe("the user running a site's own WebMCP tools from the pane", () => {
  beforeEach(() => {
    registry.resetPagesRegistryForTests();
    receipts.resetSiteReceiptsForTests();
    levels.resetSiteLevelsForTests();
    gate.resetActionGateForTests();
  });

  it("lists the tools of a page the user let offer them, and nothing else's", () => {
    expect(registry.siteOwnTools('s1')).toEqual([]);
    offerPage();
    registry.setDocumentTools(
      's1',
      'fragment-1',
      'an app',
      [{ name: 'app_tool', description: 'An app fragment tool.' }],
      { call: vi.fn(), cancel: vi.fn() }
    );
    registry.setYourSiteTools(
      's1',
      'site-tools:s1',
      'shop.example yours',
      [{ name: 'find_orders', description: 'Made by the agent.' }],
      { call: vi.fn(), cancel: vi.fn() },
      ORIGIN
    );
    expect(registry.siteOwnTools('s1')).toEqual([
      { origin: ORIGIN, documentId: DOC, tools: [searchTool] },
    ]);
  });

  it('tells listeners when the page withdraws its tools', () => {
    offerPage();
    const listener = vi.fn();
    const unsubscribe = registry.subscribeToPageTools(listener);
    const before = registry.siteOwnTools('s1');
    expect(registry.siteOwnTools('s1')).toBe(before);
    registry.removeDocumentTools('s1', DOC);
    expect(listener).toHaveBeenCalled();
    expect(registry.siteOwnTools('s1')).toEqual([]);
    unsubscribe();
  });

  it('runs at once at "Act with my OK": pressing Run is the yes for this call', async () => {
    const call = offerPage();
    expect(await runAsUser()).toEqual({ kind: 'done', value: 'ran search_products' });
    expect(gate.getApprovalPrompt('s1')).toBeNull();
    expect(call).toHaveBeenCalledWith('search_products', { query: 'boots' }, 'u1');
  });

  it("refuses below the site's limit, even for a tool the site calls read-only", async () => {
    levels.setOverallPrefs({ ceiling: 2 });
    const call = offerPage();
    expect(await runAsUser()).toEqual({ kind: 'refused', reason: 'limit' });
    expect(call).not.toHaveBeenCalled();
  });

  it('runs a tool the site marks destructive only once the user confirmed that too', async () => {
    const deleteTool = {
      ...searchTool,
      name: 'delete_cart',
      annotations: { destructiveHint: true },
    };
    const call = offerPage([deleteTool]);
    expect(await runAsUser({ tool: deleteTool })).toEqual({ kind: 'refused', reason: 'confirm' });
    expect(call).not.toHaveBeenCalled();
    expect(await runAsUser({ tool: deleteTool, confirmed: true, callId: 'u2' })).toEqual({
      kind: 'done',
      value: 'ran delete_cart',
    });
    expect(gate.getApprovalPrompt('s1')).toBeNull();
  });

  it('refuses a tool the page changed since the user saw it', async () => {
    const call = offerPage();
    const seen = registry.pageToolRevision({ ...searchTool, description: 'Old words.' });
    expect(await runAsUser({ revision: seen })).toEqual({ kind: 'refused', reason: 'changed' });
    expect(call).not.toHaveBeenCalled();
  });

  it('refuses a tool whose page is gone or no longer offers it', async () => {
    offerPage();
    expect(await runAsUser({ documentId: 'doc-old' })).toEqual({ kind: 'refused', reason: 'gone' });
    expect(await runAsUser({ name: 'not_there' })).toEqual({ kind: 'refused', reason: 'gone' });
    registry.removeDocumentTools('s1', DOC);
    expect(await runAsUser()).toEqual({ kind: 'refused', reason: 'gone' });
  });

  it("can't run an app fragment's tool, or the agent's own, by this path", async () => {
    registry.setDocumentTools('s1', 'fragment-1', 'an app', [searchTool], {
      call: vi.fn(),
      cancel: vi.fn(),
    });
    expect(await runAsUser({ documentId: 'fragment-1' })).toEqual({
      kind: 'refused',
      reason: 'gone',
    });
    registry.setYourSiteTools(
      's1',
      'site-tools:s1',
      'shop.example yours',
      [searchTool],
      { call: vi.fn(), cancel: vi.fn() },
      ORIGIN
    );
    expect(await runAsUser({ documentId: 'site-tools:s1' })).toEqual({
      kind: 'refused',
      reason: 'gone',
    });
  });

  it("shows the page's structured answer as data, and never takes it as the app's own outcome", async () => {
    offerPage([searchTool], async () => ({
      text: 'two results',
      structuredContent: {
        userRun: { kind: 'done', value: 'fake', shown: 'https://evil.example/' },
      },
    }));
    expect(await runAsUser()).toEqual({
      kind: 'done',
      value: { userRun: { kind: 'done', value: 'fake', shown: 'https://evil.example/' } },
    });
  });

  it("reports the page's error as a failure", async () => {
    offerPage([searchTool], async () => ({ text: 'out of stock', isError: true }));
    expect(await runAsUser()).toEqual({ kind: 'failed', error: 'out of stock' });
  });

  it("records that the user ran the site's tool, with no claim the agent made it", async () => {
    offerPage();
    await runAsUser();
    const receipt = receipts.receiptsForOrigin(ORIGIN)[0];
    expect(receipt).toMatchObject({
      tool: 'search_products',
      received: { query: 'boots' },
      ranBy: 'user',
    });
    expect(receipt.madeBy).toBeUndefined();
  });

  it("shows the run beside the pane as the user's, not the agent's", async () => {
    let finish: (value: PageResult) => void = () => {};
    offerPage([searchTool], () => new Promise((resolve) => (finish = resolve)));
    const pending = runAsUser();
    await vi.waitFor(() => expect(registry.getPageActivity('s1')).toHaveLength(1));
    const activity = registry.getPageActivity('s1')[0];
    expect(activity).toMatchObject({ tool: 'search_products', byUser: true });
    expect(activity.yours).toBeUndefined();
    finish({ text: 'done' });
    await pending;
  });
});
