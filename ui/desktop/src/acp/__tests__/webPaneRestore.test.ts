import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { WebPaneEvent } from '../../webPaneMain';

vi.mock('../pagesRegistry', () => ({
  setDocumentTools: vi.fn(),
  removeDocumentTools: vi.fn(),
  holdDocumentTools: vi.fn(),
  setPaneTools: vi.fn(),
  wirePagesRegistry: vi.fn(),
  runPageToolAsUser: vi.fn(),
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

function navigated(sessionId: string, url: string, title = 'Page'): void {
  emit({ type: 'navigated', sessionId, url, title, canGoBack: false });
}

function loadPage(sessionId: string, url: string): void {
  const { host, origin } = new URL(url);
  const documentId = `page-${++pagesLoaded}`;
  emit({ type: 'document', sessionId, documentId, host, origin });
  emit({ type: 'tools', sessionId, documentId, tools: [] });
  navigated(sessionId, url);
}

const electronWebPane = {
  open: vi.fn(
    async (
      sessionId: string,
      _guestId: number,
      url: string
    ): Promise<{ url: string; title: string; status?: number; shown?: false }> => {
      loadPage(sessionId, url);
      return { url, title: 'Page', status: 200 };
    }
  ),
  go: vi.fn(async (sessionId: string, _guestId: number, url: string) => {
    loadPage(sessionId, url);
    return { url, title: 'Page', status: 200 };
  }),
  close: vi.fn(async (sessionId: string) => emit({ type: 'closed', sessionId })),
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
      close: vi.fn(async () => {}),
      onGate: vi.fn(() => () => {}),
      onGateWithdraw: vi.fn(() => () => {}),
    },
  },
  writable: true,
});

const webPane = await import('../webPane');
const paneControl = await import('../paneControl');
const registry = await import('../pagesRegistry');
const saved = await import('../savedWebPanes');

// Stands in for WebPaneHost: every open pane's <webview> attaches at once.
let hostAttaches = true;
function attachHost(): void {
  webPane.getOpenWebPaneIds().forEach((id, index) => webPane.noteWebPaneGuest(id, 100 + index));
}
webPane.subscribeToWebPanes(() => {
  if (hostAttaches) attachHost();
});

// What survives a restart is localStorage; everything held in memory doesn't.
function restartApp(): void {
  webPane.resetWebPaneForTests();
  vi.clearAllMocks();
}

describe('restoring a chat’s web pane after a restart', () => {
  beforeEach(() => {
    hostAttaches = true;
    localStorage.clear();
    webPane.resetWebPaneForTests();
    vi.clearAllMocks();
  });

  it('reopens the page the chat showed when the app quit', async () => {
    await webPane.openWebPaneByUser('s1', 'https://tale.fyi/');
    navigated('s1', 'https://tale.fyi/books/42');
    // Quitting destroys the pane in main, which reports it closed.
    emit({ type: 'closed', sessionId: 's1' });
    restartApp();

    await webPane.restoreWebPane('s1');

    expect(electronWebPane.open).toHaveBeenCalledTimes(1);
    expect(electronWebPane.open).toHaveBeenCalledWith(
      's1',
      expect.any(Number),
      'https://tale.fyi/books/42',
      { by: 'app' }
    );
    expect(electronWebPane.go).not.toHaveBeenCalled();
    expect(webPane.getWebPane('s1')).toMatchObject({
      url: 'https://tale.fyi/books/42',
      loading: false,
    });
  });

  it('remembers the page the agent opened too', async () => {
    paneControl.letAgentDrivePane('s1', 'turn');
    await webPane.attachPagesSession('s1');
    const handler = vi.mocked(registry.setPaneTools).mock.calls.at(-1)![2] as {
      call: (name: string, args: Record<string, unknown>, callId: string) => Promise<unknown>;
    };
    await handler.call('webpane_open', { url: 'https://example.com/' }, 'call-1');
    restartApp();

    await webPane.restoreWebPane('s1');

    expect(electronWebPane.open).toHaveBeenCalledWith(
      's1',
      expect.any(Number),
      'https://example.com/',
      { by: 'app' }
    );
  });

  it('leaves a chat closed when its pane was closed before quitting', async () => {
    await webPane.openWebPaneByUser('s1', 'https://tale.fyi/');
    await webPane.closeWebPane({ sessionId: 's1' });
    restartApp();

    await webPane.restoreWebPane('s1');

    expect(electronWebPane.open).not.toHaveBeenCalled();
    expect(webPane.getWebPane('s1')).toBeUndefined();
  });

  it('restores nothing for a chat that never had a page', async () => {
    await webPane.restoreWebPane('s2');

    expect(electronWebPane.open).not.toHaveBeenCalled();
    expect(webPane.getWebPane('s2')).toBeUndefined();
  });

  it('keeps each chat’s own page', async () => {
    await webPane.openWebPaneByUser('s1', 'https://tale.fyi/');
    await webPane.openWebPaneByUser('s2', 'https://example.com/');
    restartApp();

    await webPane.restoreWebPane('s2');

    expect(electronWebPane.open).toHaveBeenCalledTimes(1);
    expect(electronWebPane.open).toHaveBeenCalledWith(
      's2',
      expect.any(Number),
      'https://example.com/',
      { by: 'app' }
    );
  });

  it('keeps the last web page when the pane moves to one that isn’t', async () => {
    await webPane.openWebPaneByUser('s1', 'https://tale.fyi/');
    navigated('s1', 'about:blank');
    restartApp();

    await webPane.restoreWebPane('s1');

    expect(electronWebPane.open).toHaveBeenCalledWith(
      's1',
      expect.any(Number),
      'https://tale.fyi/',
      { by: 'app' }
    );
  });

  it('opens the page once when the chat is shown twice at once, as StrictMode does', async () => {
    await webPane.openWebPaneByUser('s1', 'https://tale.fyi/');
    restartApp();

    await Promise.all([webPane.restoreWebPane('s1'), webPane.restoreWebPane('s1')]);

    expect(electronWebPane.open).toHaveBeenCalledTimes(1);
  });

  it('leaves a pane that is already open alone', async () => {
    await webPane.openWebPaneByUser('s1', 'https://tale.fyi/');
    vi.clearAllMocks();

    await webPane.restoreWebPane('s1');

    expect(electronWebPane.open).not.toHaveBeenCalled();
    expect(electronWebPane.go).not.toHaveBeenCalled();
  });

  it('doesn’t let the agent drive the restored pane until the user starts a turn', async () => {
    await webPane.openWebPaneByUser('s1', 'https://tale.fyi/');
    restartApp();
    paneControl.resetPaneControlForTests();

    await webPane.restoreWebPane('s1');

    expect(paneControl.agentMayDrivePane('s1')).toBe(false);
  });

  it('closes the pane and forgets the page when the site no longer has it', async () => {
    await webPane.openWebPaneByUser('s1', 'https://tale.fyi/gone');
    restartApp();
    electronWebPane.open.mockImplementationOnce(async (_sessionId, _guestId, url) => ({
      url,
      title: '',
      status: 404,
      shown: false,
    }));

    await webPane.restoreWebPane('s1');

    expect(electronWebPane.close).toHaveBeenCalledWith('s1');
    expect(webPane.getWebPane('s1')).toBeUndefined();
    expect(saved.savedWebPaneUrl('s1')).toBeUndefined();
  });

  it('forgets a chat’s page when the chat is deleted', async () => {
    await webPane.openWebPaneByUser('s1', 'https://tale.fyi/');
    await webPane.openWebPaneByUser('s2', 'https://example.com/');

    saved.forgetWebPane('s1');

    expect(saved.savedWebPaneUrl('s1')).toBeUndefined();
    expect(saved.savedWebPaneUrl('s2')).toBe('https://example.com/');
  });

  it('ignores a saved list it can’t read', async () => {
    localStorage.setItem(saved.SAVED_WEB_PANES_KEY, '{not json');

    await webPane.restoreWebPane('s1');

    expect(electronWebPane.open).not.toHaveBeenCalled();
  });

  it('never restores a saved address that isn’t a web page', async () => {
    localStorage.setItem(saved.SAVED_WEB_PANES_KEY, JSON.stringify({ s1: 'file:///etc/passwd' }));

    await webPane.restoreWebPane('s1');

    expect(electronWebPane.open).not.toHaveBeenCalled();
  });

  it('stands down when the user goes somewhere before the restored page starts', async () => {
    await webPane.openWebPaneByUser('s1', 'https://tale.fyi/');
    restartApp();
    hostAttaches = false;

    const restoring = webPane.restoreWebPane('s1');
    const going = webPane.openWebPaneByUser('s1', 'https://example.com/');
    attachHost();
    await Promise.all([restoring, going]);

    expect(electronWebPane.open).not.toHaveBeenCalled();
    expect(electronWebPane.go).toHaveBeenCalledWith(
      's1',
      expect.any(Number),
      'https://example.com/'
    );
    expect(webPane.getWebPane('s1')).toMatchObject({ url: 'https://example.com/' });
    expect(saved.savedWebPaneUrl('s1')).toBe('https://example.com/');
  });

  it('stands down when the agent opens a page before the restored page starts', async () => {
    await webPane.openWebPaneByUser('s1', 'https://tale.fyi/');
    restartApp();
    paneControl.letAgentDrivePane('s1', 'turn');
    await webPane.attachPagesSession('s1');
    const handler = vi.mocked(registry.setPaneTools).mock.calls.at(-1)![2] as {
      call: (name: string, args: Record<string, unknown>, callId: string) => Promise<unknown>;
    };
    hostAttaches = false;

    const restoring = webPane.restoreWebPane('s1');
    const opening = handler.call('webpane_open', { url: 'https://example.com/' }, 'call-1');
    attachHost();
    await Promise.all([restoring, opening]);

    expect(electronWebPane.open).toHaveBeenCalledTimes(1);
    expect(electronWebPane.open).toHaveBeenCalledWith(
      's1',
      expect.any(Number),
      'https://example.com/'
    );
    expect(saved.savedWebPaneUrl('s1')).toBe('https://example.com/');
  });
});
