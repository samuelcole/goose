import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { WebPaneEvent } from '../../webPaneMain';

const setDocumentTools = vi.fn();
const removeDocumentTools = vi.fn();
const setPaneTools = vi.fn();
const wirePagesRegistry = vi.fn();
vi.mock('../pagesRegistry', () => ({
  setDocumentTools,
  removeDocumentTools,
  setPaneTools,
  wirePagesRegistry,
  runPageToolAsUser: vi.fn(async () => ({ kind: 'ran' })),
}));

const sessionExtensionsAdd_unstable = vi.fn().mockResolvedValue(undefined);
const sessionExtensionsRemove_unstable = vi.fn().mockResolvedValue(undefined);
vi.mock('../acpConnection', () => ({
  getAcpClient: async () => ({
    goose: { sessionExtensionsAdd_unstable, sessionExtensionsRemove_unstable },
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
  open: vi.fn(
    async (
      sessionId: string,
      _guestId: number,
      url: string
    ): Promise<{ url: string; title: string; status: number; shown?: false }> => {
      loadPage(sessionId, url);
      return { url, title: 'Tale', status: 200 };
    }
  ),
  go: vi.fn(async (_sessionId: string, _guestId: number, url: string) => ({
    url,
    title: 'Amtrak',
    status: 200,
  })),
  close: vi.fn(async () => emit({ type: 'closed', sessionId: 's1' })),
  callTool: vi.fn(),
  cancelTool: vi.fn(),
  agentAnswer: vi.fn(async (..._args: unknown[]) => {}),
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
const electronPages = {
  attach: vi.fn(async (sessionId: string) => ({
    url: `http://127.0.0.1:0/pages/${sessionId}/mcp`,
    token: 't',
  })),
  setTools: vi.fn(),
  onCall: vi.fn(() => () => {}),
  onCancel: vi.fn(() => () => {}),
};
const electronSiteRelay = {
  open: vi.fn(async (sessionId: string, url: string) => ({
    url: `http://127.0.0.1:9/site/${sessionId}/mcp`,
    token: `relay-token-for-${new URL(url).host}`,
  })),
  close: vi.fn(async () => {}),
  onGate: vi.fn(() => () => {}),
  onGateWithdraw: vi.fn(() => () => {}),
};
Object.defineProperty(window, 'electron', {
  value: { webPane: electronWebPane, pages: electronPages, siteRelay: electronSiteRelay },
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
const paneHold = await import('../paneHold');

async function callPaneTool(name: string, args: Record<string, unknown> = {}) {
  const call = setPaneTools.mock.calls.at(-1);
  const handler = call![2] as {
    call: (name: string, args: Record<string, unknown>, callId: string) => Promise<unknown>;
  };
  return (await handler.call(name, args, 'call-1')) as { text: string; isError?: boolean };
}

async function openAsAgent(url = 'https://shop.example/') {
  await webPane.attachPagesSession('s1');
  const opened = await callPaneTool('webpane_open', { url });
  expect(opened.isError).toBeFalsy();
}

function userScrolls(at = Date.now()) {
  emit({
    type: 'userActed',
    sessionId: 's1',
    kind: 'scroll',
    url: 'https://shop.example/books',
    at,
  } as unknown as WebPaneEvent);
}

describe('the user holds the web pane', () => {
  beforeEach(() => {
    localStorage.clear();
    grants.resetPageGrantsForTests();
    receipts.resetSiteReceiptsForTests();
    levels.resetSiteLevelsForTests();
    gate.resetActionGateForTests();
    webPane.resetWebPaneForTests();
    paneHold.resetPaneHoldForTests();
    hostAttaches = true;
    vi.clearAllMocks();
  });

  it.each([
    ['webpane_open', { url: 'https://other.example/' }],
    ['webpane_point', { ref: 'e1' }],
    ['webpane_act', { actions: [{ do: 'click', ref: 'e1' }] }],
    ['webpane_close', {}],
    ['webpane_tool_run', { name: 'find_books', input: {} }],
  ])('refuses %s once the user has used the pane, and says what they did', async (name, args) => {
    await openAsAgent();
    userScrolls(Date.now() - 12_000);
    electronWebPane.open.mockClear();

    const result = await callPaneTool(name, args);

    expect(result.isError).toBe(true);
    expect(result.text).toContain(name);
    expect(result.text).toMatch(/the user scrolled/i);
    expect(result.text).toContain('https://shop.example/books');
    expect(result.text).toMatch(/12 seconds ago/);
    expect(result.text).toMatch(/next message/);
    expect(result.text).toMatch(/webpane_read|webpane_snapshot/);
    expect(result.text).toMatch(/tell the user|ask/i);
    expect(electronWebPane.open).not.toHaveBeenCalled();
    expect(electronWebPane.point).not.toHaveBeenCalled();
    expect(electronWebPane.act).not.toHaveBeenCalled();
    expect(electronWebPane.close).not.toHaveBeenCalled();
  });

  it('still lets the agent read the page the user is on', async () => {
    await openAsAgent();
    userScrolls();
    electronWebPane.read.mockResolvedValueOnce({
      url: 'https://shop.example/books',
      title: 'Books',
      text: 'A list of books.',
      selection: '',
    });
    electronWebPane.snapshot.mockResolvedValueOnce({
      url: 'https://shop.example/books',
      title: 'Books',
      outline: '- document "Books"\n  - link "Ghost Squad" [ref=e1]',
      truncated: false,
    });

    expect((await callPaneTool('webpane_read')).isError).toBeFalsy();
    expect((await callPaneTool('webpane_snapshot')).isError).toBeFalsy();
  });

  it("names each kind of thing the user did, in the agent's words", async () => {
    await openAsAgent();
    const said: Record<string, RegExp> = {
      click: /the user clicked/i,
      type: /the user typed/i,
      touch: /the user touched/i,
      address: /the user went to an address/i,
      back: /the user went back/i,
      forward: /the user went forward/i,
      reload: /the user reloaded/i,
    };
    for (const [kind, pattern] of Object.entries(said)) {
      emit({
        type: 'userActed',
        sessionId: 's1',
        kind,
        url: 'https://shop.example/books',
        at: Date.now(),
      } as unknown as WebPaneEvent);
      expect((await callPaneTool('webpane_open', { url: 'https://x.example/' })).text).toMatch(
        pattern
      );
    }
  });

  it('holds only the chat whose pane the user used', async () => {
    await openAsAgent();
    emit({
      type: 'userActed',
      sessionId: 's2',
      kind: 'click',
      url: 'https://elsewhere.example/',
      at: Date.now(),
    } as unknown as WebPaneEvent);

    expect(
      (await callPaneTool('webpane_open', { url: 'https://other.example/' })).isError
    ).toBeFalsy();
  });

  it("hands the pane back when the user's next message goes out", async () => {
    await openAsAgent();
    userScrolls();
    paneHold.handPaneBack('s1');

    const result = await callPaneTool('webpane_open', { url: 'https://other.example/' });

    expect(result.isError).toBeFalsy();
    expect(electronWebPane.open).toHaveBeenLastCalledWith(
      's1',
      expect.any(Number),
      'https://other.example/'
    );
  });

  it('holds the pane when the user runs a tool from the tool bench, and names the tool', async () => {
    await openAsAgent();
    await webPane.runPageToolByUser('s1', {
      documentId: 'page-1',
      name: 'search_books',
      input: {},
      revision: 'r',
      confirmed: true,
    });

    const result = await callPaneTool('webpane_open', { url: 'https://other.example/' });

    expect(result.isError).toBe(true);
    expect(result.text).toMatch(/the user ran search_books/i);
  });
});
