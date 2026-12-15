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
        quotedText: 'Best Picture',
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
      {
        url: 'https://oscars.org/2026',
        searchId: 's-oscars',
        rank: 1,
        status: 'cited',
        quotedText: 'Best Picture',
      },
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

  it('after two searches and three opened pages, links each page to its search and rank, and marks the cited ones', async () => {
    searchWeb.mockResolvedValueOnce({ ok: true, response: RESPONSE });
    await callPaneTool('web_search', { query: 'best picture 2026' });
    searchWeb.mockResolvedValueOnce({
      ok: true,
      response: {
        object: 'search',
        searchId: 's-academy',
        search_tool: 'keenable',
        results: [
          {
            rank: 1,
            title: 'Academy history',
            url: 'https://academy.example/history',
            snippet: 'Since 1929.',
            date: '2026-01-02',
          },
        ],
      },
    });
    await callPaneTool('web_search', { query: 'academy awards history' });

    electronWebPane.open.mockImplementationOnce(loadedPage('https://oscars.org/2026', 'Oscars'));
    await callPaneTool('webpane_open', { url: 'https://oscars.org/2026' });
    electronWebPane.point.mockResolvedValueOnce({ ok: true });
    await callPaneTool('webpane_point', { text: 'Best Picture' });

    electronWebPane.open.mockImplementationOnce(
      loadedPage('https://www.npr.org/2026-winners/', 'NPR')
    );
    await callPaneTool('webpane_open', { url: 'https://npr.org/2026-winners' });

    electronWebPane.open.mockImplementationOnce(
      loadedPage('https://academy.example/history', 'History')
    );
    await callPaneTool('webpane_open', { url: 'https://academy.example/history' });
    electronWebPane.point.mockResolvedValueOnce({ ok: true });
    await callPaneTool('webpane_point', { text: 'Since 1929' });

    const trail = searchTrailFor('s1');
    expect(trail.searches.map((s) => [s.searchId, s.query, s.searchTool])).toEqual([
      ['s-oscars', 'best picture 2026', 'otari'],
      ['s-academy', 'academy awards history', 'keenable'],
    ]);
    expect(trail.searches[0].results.every((r) => r.date === undefined)).toBe(true);
    expect(trail.searches[1].results[0].date).toBe('2026-01-02');
    expect(trail.pages).toEqual([
      {
        url: 'https://oscars.org/2026',
        searchId: 's-oscars',
        rank: 1,
        status: 'cited',
        quotedText: 'Best Picture',
      },
      {
        url: 'https://npr.org/2026-winners',
        landedUrl: 'https://www.npr.org/2026-winners/',
        searchId: 's-oscars',
        rank: 2,
        status: 'opened',
      },
      {
        url: 'https://academy.example/history',
        searchId: 's-academy',
        rank: 1,
        status: 'cited',
        quotedText: 'Since 1929',
      },
    ]);
  });

  it('forgetting the trail leaves nothing behind', async () => {
    searchWeb.mockResolvedValue({ ok: true, response: RESPONSE });
    await callPaneTool('web_search', { query: 'best picture 2026' });
    forgetSearchTrail('s1');
    expect(searchTrailFor('s1')).toEqual({ searches: [], pages: [] });
  });

  it('records a bot check as a dead end, not an open', async () => {
    searchWeb.mockResolvedValue({ ok: true, response: RESPONSE });
    await callPaneTool('web_search', { query: 'best picture 2026' });

    electronWebPane.open.mockImplementationOnce(
      loadedPage('https://oscars.org/2026', 'Just a moment...')
    );
    await callPaneTool('webpane_open', { url: 'https://oscars.org/2026' });

    expect(searchTrailFor('s1').pages).toEqual([
      {
        url: 'https://oscars.org/2026',
        searchId: 's-oscars',
        rank: 1,
        status: 'failed',
        reason: 'blocked',
      },
    ]);
  });

  it('records a missing page as a dead end, by the address it was asked for', async () => {
    searchWeb.mockResolvedValue({ ok: true, response: RESPONSE });
    await callPaneTool('web_search', { query: 'best picture 2026' });

    electronWebPane.open.mockResolvedValueOnce({
      url: 'https://oscars.org/2026',
      status: 404,
      shown: false,
    });
    await callPaneTool('webpane_open', { url: 'https://oscars.org/2026' });

    expect(searchTrailFor('s1').pages).toEqual([
      {
        url: 'https://oscars.org/2026',
        searchId: 's-oscars',
        rank: 1,
        status: 'failed',
        reason: 'not found',
      },
    ]);
  });

  it('never cites a dead end: a point after a blocked open finds nothing linked', async () => {
    searchWeb.mockResolvedValue({ ok: true, response: RESPONSE });
    await callPaneTool('web_search', { query: 'best picture 2026' });
    electronWebPane.open.mockImplementationOnce(
      loadedPage('https://oscars.org/2026', 'Just a moment...')
    );
    await callPaneTool('webpane_open', { url: 'https://oscars.org/2026' });

    electronWebPane.point.mockResolvedValueOnce({ ok: true });
    await callPaneTool('webpane_point', { text: 'anything' });

    expect(searchTrailFor('s1').pages[0].status).toBe('failed');
  });

  it('cites a page opened with show, the same as a later webpane_point', async () => {
    searchWeb.mockResolvedValue({ ok: true, response: RESPONSE });
    await callPaneTool('web_search', { query: 'best picture 2026' });

    electronWebPane.open.mockImplementationOnce(loadedPage('https://oscars.org/2026', 'Oscars'));
    electronWebPane.point.mockResolvedValueOnce({ ok: true });
    await callPaneTool('webpane_open', {
      url: 'https://oscars.org/2026',
      show: 'Best Picture goes to...',
    });

    expect(searchTrailFor('s1').pages).toEqual([
      {
        url: 'https://oscars.org/2026',
        searchId: 's-oscars',
        rank: 1,
        status: 'cited',
        quotedText: 'Best Picture goes to...',
      },
    ]);
  });

  describe('reopenPageInPane, a click on a recorded page', () => {
    it('opens the pane even when it was fully closed, by the same path the pane itself uses to restore its own saved page', async () => {
      electronWebPane.open.mockImplementationOnce(loadedPage('https://oscars.org/2026', 'Oscars'));
      await webPane.reopenPageInPane('s1', 'https://oscars.org/2026');
      expect(electronWebPane.open).toHaveBeenCalledWith(
        's1',
        expect.any(Number),
        'https://oscars.org/2026',
        { by: 'app' }
      );
      expect(webPane.getWebPane('s1')?.url).toBe('https://oscars.org/2026');
    });

    it('points at the quoted passage once the page is open', async () => {
      electronWebPane.open.mockImplementationOnce(loadedPage('https://oscars.org/2026', 'Oscars'));
      electronWebPane.point.mockResolvedValueOnce({ ok: true });
      await webPane.reopenPageInPane('s1', 'https://oscars.org/2026', 'Best Picture goes to...');
      expect(electronWebPane.point).toHaveBeenCalledWith(
        's1',
        { text: 'Best Picture goes to...' },
        'https://oscars.org'
      );
    });

    it('never points when the page never opened', async () => {
      electronWebPane.open.mockResolvedValueOnce({
        url: 'https://oscars.org/2026',
        status: 404,
        shown: false,
      });
      await webPane.reopenPageInPane('s1', 'https://oscars.org/2026', 'Best Picture goes to...');
      expect(electronWebPane.point).not.toHaveBeenCalled();
    });
  });
});
