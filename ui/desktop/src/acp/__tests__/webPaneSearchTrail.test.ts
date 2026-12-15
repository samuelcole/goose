import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { WebPaneEvent } from '../../webPaneMain';

const setPaneTools = vi.fn();
vi.mock('../pagesRegistry', () => ({
  setDocumentTools: vi.fn(),
  removeDocumentTools: vi.fn(),
  setPaneTools,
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
function loadedPage(url: string, title: string) {
  return vi.fn(async (sessionId: string) => {
    const { host, origin } = new URL(url);
    const documentId = `page-${++pagesLoaded}`;
    // Main reports where the pane landed, as it does after a redirect.
    emit({ type: 'navigated', sessionId, url, title, canGoBack: false });
    emit({ type: 'document', sessionId, documentId, host, origin });
    emit({ type: 'loaded', sessionId, documentId });
    return { url, title, status: 200 };
  });
}

const searchWeb = vi.fn();
const electronWebPane = {
  open: vi.fn(),
  go: vi.fn(),
  close: vi.fn(),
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
    search: { web: searchWeb },
  },
  writable: true,
});

const webPane = await import('../webPane');
const paneControl = await import('../paneControl');
const { searchTrailFor, forgetSearchTrail } = await import('../searchTrail');
// Stands in for WebPaneHost: every open pane's <webview> attaches at once.
webPane.subscribeToWebPanes(() => {
  webPane.getOpenWebPaneIds().forEach((id, index) => webPane.noteWebPaneGuest(id, 100 + index));
});

async function callPaneTool(name: string, args: Record<string, unknown> = {}) {
  const call = setPaneTools.mock.calls.at(-1);
  const handler = call![2] as {
    call: (name: string, args: Record<string, unknown>, callId: string) => Promise<unknown>;
  };
  return (await handler.call(name, args, `call-${Math.random()}`)) as {
    text: string;
    isError?: boolean;
  };
}

const RESPONSE = {
  object: 'search' as const,
  searchId: 's-oscars',
  search_tool: 'otari',
  results: [
    { rank: 1, title: 'Oscars 2026', url: 'https://oscars.org/2026', snippet: 'Winners...' },
    { rank: 2, title: 'NPR recap', url: 'https://npr.org/2026-winners', snippet: 'A recap...' },
  ],
};

describe('the search trail, through the real pane tools', () => {
  beforeEach(async () => {
    localStorage.clear();
    webPane.resetWebPaneForTests();
    vi.clearAllMocks();
    paneControl.letAgentDrivePane('s1', 'turn');
    await webPane.attachPagesSession('s1');
  });

  it('links a page opened from a search result to that search and rank, leaving an unrelated open unlinked', async () => {
    searchWeb.mockResolvedValue({ ok: true, response: RESPONSE });
    await callPaneTool('web_search', { query: 'best picture 2026' });

    electronWebPane.open.mockImplementationOnce(loadedPage('https://npr.org/2026-winners', 'NPR'));
    await callPaneTool('webpane_open', { url: 'https://npr.org/2026-winners' });

    electronWebPane.open.mockImplementationOnce(
      loadedPage('https://example.com/elsewhere', 'Else')
    );
    await callPaneTool('webpane_open', { url: 'https://example.com/elsewhere' });

    const trail = searchTrailFor('s1');
    expect(trail.searches).toHaveLength(1);
    expect(trail.pages).toEqual([
      { url: 'https://npr.org/2026-winners', searchId: 's-oscars', rank: 2, status: 'opened' },
    ]);
  });

  it('links an open that redirected to the result it was opened from, and cites it there', async () => {
    searchWeb.mockResolvedValue({ ok: true, response: RESPONSE });
    await callPaneTool('web_search', { query: 'best picture 2026' });
    electronWebPane.open.mockImplementationOnce(
      loadedPage('https://www.npr.org/2026-winners/', 'NPR')
    );
    await callPaneTool('webpane_open', { url: 'https://npr.org/2026-winners' });
    electronWebPane.point.mockResolvedValueOnce({ ok: true });
    await callPaneTool('webpane_point', { text: 'Best Picture' });

    expect(searchTrailFor('s1').pages).toEqual([
      {
        url: 'https://npr.org/2026-winners',
        landedUrl: 'https://www.npr.org/2026-winners/',
        searchId: 's-oscars',
        rank: 2,
        status: 'cited',
      },
    ]);
  });

  it('marks the page the agent pointed at as cited', async () => {
    searchWeb.mockResolvedValue({ ok: true, response: RESPONSE });
    await callPaneTool('web_search', { query: 'best picture 2026' });
    electronWebPane.open.mockImplementationOnce(loadedPage('https://oscars.org/2026', 'Oscars'));
    await callPaneTool('webpane_open', { url: 'https://oscars.org/2026' });

    electronWebPane.point.mockResolvedValueOnce({ ok: true });
    await callPaneTool('webpane_point', { text: 'Best Picture' });

    expect(searchTrailFor('s1').pages).toEqual([
      { url: 'https://oscars.org/2026', searchId: 's-oscars', rank: 1, status: 'cited' },
    ]);
  });

  it('a failed point never marks the page cited', async () => {
    searchWeb.mockResolvedValue({ ok: true, response: RESPONSE });
    await callPaneTool('web_search', { query: 'best picture 2026' });
    electronWebPane.open.mockImplementationOnce(loadedPage('https://oscars.org/2026', 'Oscars'));
    await callPaneTool('webpane_open', { url: 'https://oscars.org/2026' });

    electronWebPane.point.mockResolvedValueOnce({ ok: false, reason: 'notFound' });
    await callPaneTool('webpane_point', { text: 'Not on the page' });

    expect(searchTrailFor('s1').pages[0]?.status).toBe('opened');
  });

  it('forgetting the trail leaves nothing behind', async () => {
    searchWeb.mockResolvedValue({ ok: true, response: RESPONSE });
    await callPaneTool('web_search', { query: 'best picture 2026' });
    forgetSearchTrail('s1');
    expect(searchTrailFor('s1')).toEqual({ searches: [], pages: [] });
  });
});
