import { EventEmitter } from 'node:events';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { WebPaneEvent } from './webPaneMain';

type Handler = (event: { sender: FakeContents }, ...args: unknown[]) => unknown;

const handlers = new Map<string, Handler>();
const appListeners = new Map<string, (...args: unknown[]) => void>();
const contentsById = new Map<number, FakeContents>();

type HeadersDetails = {
  resourceType: string;
  webContentsId: number;
  statusCode: number;
  url: string;
};
type HeadersListener = (
  details: HeadersDetails,
  callback: (response: { cancel?: boolean }) => void
) => void;
let onHeadersReceived: HeadersListener | null = null;
const ELECTRON_USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Skink/1.63.0 Chrome/156.0.8078.100 Electron/45.4.1 Safari/537.36';
let paneUserAgent: string | undefined;
// What each address answers; anything not listed answers 200.
const statusFor = new Map<string, number>();
// A load of an address listed here waits for its headers until released.
const heldHeaders = new Map<string, Promise<void>>();
function holdHeaders(url: string): () => void {
  let release!: () => void;
  heldHeaders.set(url, new Promise((resolve) => (release = resolve)));
  return release;
}

class FakeContents extends EventEmitter {
  static nextId = 1;
  readonly id = FakeContents.nextId++;
  url = 'about:blank';
  title = '';
  hostWebContents: FakeContents | null = null;
  sent: Array<{ channel: string; payload: unknown }> = [];
  // Mirrors Electron's real back-forward list, starting with the <webview>'s
  // own initial about:blank, so a test can see whether a fix actually drops
  // an entry rather than just stubbing canGoBack to whatever it expects.
  historyEntries: string[] = ['about:blank'];
  historyActiveIndex = 0;
  navigationHistory = {
    length: () => this.historyEntries.length,
    getActiveIndex: () => this.historyActiveIndex,
    getEntryAtIndex: (i: number) =>
      this.historyEntries[i] === undefined ? null : { url: this.historyEntries[i] },
    canGoBack: () => this.historyActiveIndex > 0,
    goBack: vi.fn(),
    goForward: vi.fn(),
    removeEntryAtIndex: (i: number) => {
      if (i === this.historyActiveIndex || this.historyEntries[i] === undefined) return false;
      this.historyEntries.splice(i, 1);
      if (i < this.historyActiveIndex) this.historyActiveIndex--;
      return true;
    },
  };

  constructor() {
    super();
    contentsById.set(this.id, this);
  }
  getURL() {
    return this.url;
  }
  getTitle() {
    return this.title;
  }
  isDestroyed() {
    return false;
  }
  isLoading() {
    return false;
  }
  send(channel: string, payload: unknown) {
    this.sent.push({ channel, payload });
  }
  setWindowOpenHandler() {}
  stop = vi.fn();
  reload() {}
  async loadURL(url: string) {
    this.emit('did-start-loading');
    const statusCode = statusFor.get(url) ?? 200;
    await heldHeaders.get(url);
    const response = await new Promise<{ cancel?: boolean }>((resolve) =>
      onHeadersReceived
        ? onHeadersReceived(
            { resourceType: 'mainFrame', webContentsId: this.id, statusCode, url },
            resolve
          )
        : resolve({})
    );
    if (response.cancel) {
      this.emit('did-stop-loading');
      throw Object.assign(new Error(`ERR_FAILED (-2) loading '${url}'`), { code: 'ERR_FAILED' });
    }
    this.url = url;
    this.title = new URL(url).hostname;
    this.historyEntries = [...this.historyEntries.slice(0, this.historyActiveIndex + 1), url];
    this.historyActiveIndex = this.historyEntries.length - 1;
    this.emit('did-navigate', {}, url, statusCode);
    this.emit('did-stop-loading');
  }
}

// The agent's act dispatches real input through the page's debugger; here it
// only does what a test tells it to, in the middle of the act.
let duringAct: (page: FakeContents) => void = () => {};
vi.mock('./webPaneAct', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./webPaneAct')>()),
  asActRequest: (request: unknown) => request,
  actOn: vi.fn(async (page: FakeContents) => {
    duringAct(page);
    return { ok: true };
  }),
}));

vi.mock('electron', () => ({
  app: {
    on: (name: string, listener: (...args: unknown[]) => void) => appListeners.set(name, listener),
  },
  ipcMain: {
    handle: (channel: string, handler: Handler) => handlers.set(channel, handler),
    on: (channel: string, handler: Handler) => handlers.set(channel, handler),
  },
  session: {
    fromPartition: () => ({
      getUserAgent: () => ELECTRON_USER_AGENT,
      setUserAgent: (userAgent: string) => (paneUserAgent = userAgent),
      setPermissionRequestHandler: () => {},
      setPermissionCheckHandler: () => {},
      protocol: { handle: () => {} },
      webRequest: {
        onHeadersReceived: (listener: HeadersListener) => (onHeadersReceived = listener),
      },
    }),
  },
  webContents: { fromId: (id: number) => contentsById.get(id) },
}));

async function setUp() {
  vi.resetModules();
  handlers.clear();
  appListeners.clear();
  const { registerWebPaneIpc } = await import('./webPaneMain');
  registerWebPaneIpc();
  const owner = new FakeContents();
  appListeners.get('web-contents-created')!({}, owner);
  const guest = new FakeContents();
  guest.hostWebContents = owner;
  owner.emit(
    'will-attach-webview',
    { preventDefault: () => {} },
    {},
    { src: 'about:blank', partition: 'persist:goose-web' }
  );
  owner.emit('did-attach-webview', {}, guest);
  return { owner, guest };
}

function observedBy(owner: FakeContents): Array<string> {
  return owner.sent
    .map(({ payload }) => payload as WebPaneEvent)
    .filter((event) => event.type === 'observed')
    .map((event) => (event.type === 'observed' ? event.action.by : ''));
}

describe('web pane main', () => {
  beforeEach(() => {
    contentsById.clear();
    statusFor.clear();
    heldHeaders.clear();
    onHeadersReceived = null;
  });

  it("records a page the user goes to as the user's, not the agent's", async () => {
    const { owner, guest } = await setUp();

    const page = await handlers.get('web-pane:go')!(
      { sender: owner },
      's1',
      guest.id,
      'https://www.amtrak.com/'
    );

    expect(page).toMatchObject({ url: 'https://www.amtrak.com/' });
    expect(guest.url).toBe('https://www.amtrak.com/');
    expect(observedBy(owner)).toEqual(['user']);
  });

  it("still records a page the agent opens as the agent's", async () => {
    const { owner, guest } = await setUp();

    await handlers.get('web-pane:open')!({ sender: owner }, 's1', guest.id, 'https://tale.fyi/');

    expect(observedBy(owner)).toEqual(['agent']);
  });

  it("records nothing for a page the app opens itself, neither the agent's nor the user's", async () => {
    const { owner, guest } = await setUp();

    await handlers.get('web-pane:open')!({ sender: owner }, 's1', guest.id, 'https://tale.fyi/', {
      by: 'app',
    });

    expect(guest.url).toBe('https://tale.fyi/');
    expect(observedBy(owner)).toEqual([]);
    // Past the grace window, the user's own browsing is recorded again.
    await new Promise((resolve) => setTimeout(resolve, 1600));
    await handlers.get('web-pane:go')!({ sender: owner }, 's1', guest.id, 'https://example.com/');
    expect(observedBy(owner)).toEqual(['user']);
  });

  it('goes to an address in a pane that is already open, as the user', async () => {
    const { owner, guest } = await setUp();
    await handlers.get('web-pane:open')!({ sender: owner }, 's1', guest.id, 'https://tale.fyi/');
    // Past the agent's grace window, so what follows is the user alone.
    await new Promise((resolve) => setTimeout(resolve, 1600));
    owner.sent = [];

    await handlers.get('web-pane:go')!({ sender: owner }, 's1', guest.id, 'https://example.com/');

    expect(guest.url).toBe('https://example.com/');
    expect(observedBy(owner)).toEqual(['user']);
  });

  it('disables Back on the first real page a pane shows, not counting its initial about:blank', async () => {
    const { owner, guest } = await setUp();

    await handlers.get('web-pane:open')!({ sender: owner }, 's1', guest.id, 'https://tale.fyi/');

    expect(guest.navigationHistory.canGoBack()).toBe(false);
    const navigated = owner.sent
      .map(({ payload }) => payload as WebPaneEvent)
      .filter((event) => event.type === 'navigated');
    expect(navigated.at(-1)).toMatchObject({ url: 'https://tale.fyi/', canGoBack: false });
  });

  it('leaves only real pages to go back to after a non-pane address is forced to about:blank', async () => {
    const { owner, guest } = await setUp();
    await handlers.get('web-pane:open')!({ sender: owner }, 's1', guest.id, 'https://tale.fyi/');

    // A load main's guards didn't stop commits a non-pane address; main then
    // forces the guest to about:blank (guardNavigation's did-navigate).
    await guest.loadURL('file:///etc/passwd');
    await vi.waitFor(() => expect(guest.url).toBe('about:blank'));

    // The pane moves on to a second real page.
    await handlers.get('web-pane:open')!({ sender: owner }, 's1', guest.id, 'https://example.com/');

    const entries = Array.from(
      { length: guest.navigationHistory.length() },
      (_, i) => guest.navigationHistory.getEntryAtIndex(i)?.url
    );
    expect(entries).toEqual(['https://tale.fyi/', 'https://example.com/']);
  });

  it.each(['javascript:alert(1)', 'file:///etc/passwd', 'about:blank', 'not a url'])(
    'refuses to go anywhere but the web: %s',
    async (url) => {
      const { owner, guest } = await setUp();

      await expect(
        Promise.resolve().then(() =>
          handlers.get('web-pane:go')!({ sender: owner }, 's1', guest.id, url)
        )
      ).rejects.toThrow(/http and https/);
      expect(guest.url).toBe('about:blank');
    }
  );

  it("won't adopt another window's page", async () => {
    const { guest } = await setUp();
    const stranger = new FakeContents();

    await expect(
      Promise.resolve().then(() =>
        handlers.get('web-pane:go')!({ sender: stranger }, 's1', guest.id, 'https://example.com/')
      )
    ).rejects.toThrow(/not ready/);
    expect(guest.url).toBe('about:blank');
  });

  it('tells the window while the page is loading, whoever started the load', async () => {
    const { owner, guest } = await setUp();

    await handlers.get('web-pane:go')!({ sender: owner }, 's1', guest.id, 'https://example.com/');

    const loading = owner.sent
      .map(({ payload }) => payload as WebPaneEvent)
      .filter((event) => event.type === 'loading')
      .map((event) => (event.type === 'loading' ? event.loading : null));
    expect(loading).toEqual([true, false]);
  });

  it('stops showing a load when the page crashes partway through it', async () => {
    const { owner, guest } = await setUp();
    await handlers.get('web-pane:go')!({ sender: owner }, 's1', guest.id, 'https://example.com/');
    owner.sent = [];

    guest.emit('did-start-loading');
    guest.emit('render-process-gone', {}, { reason: 'crashed' });

    const loading = owner.sent
      .map(({ payload }) => payload as WebPaneEvent)
      .filter((event) => event.type === 'loading')
      .map((event) => (event.type === 'loading' ? event.loading : null));
    expect(loading).toEqual([true, false]);
  });

  describe('a page that crashes', () => {
    async function crashedPage() {
      const { owner, guest } = await setUp();
      await handlers.get('web-pane:go')!({ sender: owner }, 's1', guest.id, 'https://tale.fyi/');
      handlers.get('web-pane-page:document')!({ sender: guest }, 'doc-1', 'tale.fyi');
      owner.sent = [];
      guest.sent = [];
      guest.emit('render-process-gone', {}, { reason: 'crashed' });
      return { owner, guest };
    }

    it('tells the window its document is gone, so its tools are withdrawn', async () => {
      const { owner } = await crashedPage();

      const gone = owner.sent
        .map(({ payload }) => payload as WebPaneEvent)
        .filter((event) => event.type === 'documentGone');
      expect(gone).toEqual([{ type: 'documentGone', sessionId: 's1', documentId: 'doc-1' }]);
    });

    it('fails a call that was waiting on the page when it crashed', async () => {
      const { owner, guest } = await setUp();
      await handlers.get('web-pane:go')!({ sender: owner }, 's1', guest.id, 'https://tale.fyi/');
      handlers.get('web-pane-page:document')!({ sender: guest }, 'doc-1', 'tale.fyi');
      const waiting = handlers.get('web-pane:call-tool')!(
        { sender: owner },
        's1',
        'doc-1',
        'call-1',
        'go_to',
        {}
      );

      guest.emit('render-process-gone', {}, { reason: 'crashed' });

      await expect(waiting).resolves.toEqual({ text: 'The page crashed.', isError: true });
    });

    it('fails a later call to its tools at once, without sending it to the dead page', async () => {
      const { owner, guest } = await crashedPage();

      const result = await handlers.get('web-pane:call-tool')!(
        { sender: owner },
        's1',
        'doc-1',
        'call-1',
        'go_to',
        {}
      );

      expect(result).toMatchObject({ isError: true });
      expect(guest.sent.filter(({ channel }) => channel === 'web-pane-page:call')).toEqual([]);
    });

    it("ignores the crashed document's late messages, and takes the next document's tools", async () => {
      const { owner, guest } = await crashedPage();

      handlers.get('web-pane-page:sync')!({ sender: guest }, 'doc-1', [{ name: 'go_to' }]);
      handlers.get('web-pane-page:document')!({ sender: guest }, 'doc-2', 'tale.fyi');
      handlers.get('web-pane-page:sync')!({ sender: guest }, 'doc-2', [{ name: 'go_to' }]);

      const tools = owner.sent
        .map(({ payload }) => payload as WebPaneEvent)
        .filter((event) => event.type === 'tools')
        .map((event) => (event.type === 'tools' ? event.documentId : ''));
      expect(tools).toEqual(['doc-2']);
    });

    it("reports the current document's load, and ignores a crashed document's", async () => {
      const { owner, guest } = await crashedPage();

      handlers.get('web-pane-page:loaded')!({ sender: guest }, 'doc-1');
      handlers.get('web-pane-page:document')!({ sender: guest }, 'doc-2', 'tale.fyi');
      handlers.get('web-pane-page:loaded')!({ sender: guest }, 'doc-2');

      const loaded = owner.sent
        .map(({ payload }) => payload as WebPaneEvent)
        .filter((event) => event.type === 'loaded');
      expect(loaded).toEqual([{ type: 'loaded', sessionId: 's1', documentId: 'doc-2' }]);
    });

    it('says nothing about a document when the page crashes before it had one', async () => {
      const { owner, guest } = await setUp();
      await handlers.get('web-pane:go')!({ sender: owner }, 's1', guest.id, 'https://tale.fyi/');

      guest.emit('render-process-gone', {}, { reason: 'crashed' });

      const types = owner.sent.map(({ payload }) => (payload as WebPaneEvent).type);
      expect(types).not.toContain('documentGone');
    });
  });

  describe('an address the agent got wrong', () => {
    it('never shows the error page: the pane keeps the page it was showing', async () => {
      const { owner, guest } = await setUp();
      await handlers.get('web-pane:open')!({ sender: owner }, 's1', guest.id, 'https://tale.fyi/');
      statusFor.set('https://tale.fyi/guessed-slug', 404);

      const page = await handlers.get('web-pane:open')!(
        { sender: owner },
        's1',
        guest.id,
        'https://tale.fyi/guessed-slug'
      );

      expect(page).toEqual({
        url: 'https://tale.fyi/guessed-slug',
        title: '',
        status: 404,
        shown: false,
      });
      expect(guest.stop).toHaveBeenCalled();
      expect(guest.url).toBe('https://tale.fyi/');
    });

    it.each([410])('treats %i, a page that is gone, the same way', async (status) => {
      const { owner, guest } = await setUp();
      statusFor.set('https://tale.fyi/old', status);

      const page = await handlers.get('web-pane:open')!(
        { sender: owner },
        's1',
        guest.id,
        'https://tale.fyi/old'
      );

      expect(page).toMatchObject({ status, shown: false });
      expect(guest.url).toBe('about:blank');
    });

    it.each([403, 429, 500, 503])(
      'still shows a %i, which can be a bot check or an outage the user should see',
      async (status) => {
        const { owner, guest } = await setUp();
        statusFor.set('https://papers.example/paper', status);

        const page = await handlers.get('web-pane:open')!(
          { sender: owner },
          's1',
          guest.id,
          'https://papers.example/paper'
        );

        expect(page).toEqual({
          url: 'https://papers.example/paper',
          title: 'papers.example',
          status,
        });
        expect(guest.url).toBe('https://papers.example/paper');
      }
    );

    it('still shows the user a missing page they went to themselves', async () => {
      const { owner, guest } = await setUp();
      statusFor.set('https://tale.fyi/typo', 404);

      const page = await handlers.get('web-pane:go')!(
        { sender: owner },
        's1',
        guest.id,
        'https://tale.fyi/typo'
      );

      expect(page).toMatchObject({ url: 'https://tale.fyi/typo', status: 404 });
      expect(page).not.toHaveProperty('shown');
      expect(guest.url).toBe('https://tale.fyi/typo');
    });

    it('still shows a missing page the user goes to while the agent is opening one', async () => {
      const { owner, guest } = await setUp();
      const release = holdHeaders('https://tale.fyi/slow');
      const agentOpen = Promise.resolve(
        handlers.get('web-pane:open')!({ sender: owner }, 's1', guest.id, 'https://tale.fyi/slow')
      ).catch(() => {});
      statusFor.set('https://tale.fyi/typo', 404);

      const page = await handlers.get('web-pane:go')!(
        { sender: owner },
        's1',
        guest.id,
        'https://tale.fyi/typo'
      );
      release();
      await agentOpen;

      expect(page).toMatchObject({ url: 'https://tale.fyi/typo', status: 404 });
      expect(guest.stop).not.toHaveBeenCalled();
    });

    it('still shows a missing page the user reaches by a link while the agent is opening one', async () => {
      const { owner, guest } = await setUp();
      const release = holdHeaders('https://tale.fyi/slow');
      const agentOpen = Promise.resolve(
        handlers.get('web-pane:open')!({ sender: owner }, 's1', guest.id, 'https://tale.fyi/slow')
      ).catch(() => {});
      statusFor.set('https://tale.fyi/dead-link', 404);
      await vi.waitFor(() =>
        expect(owner.sent.some(({ payload }) => (payload as WebPaneEvent).type === 'loading')).toBe(
          true
        )
      );

      guest.emit('will-navigate', { preventDefault: () => {} }, 'https://tale.fyi/dead-link');
      const followed = guest.loadURL('https://tale.fyi/dead-link');

      await expect(followed).resolves.toBeUndefined();
      expect(guest.url).toBe('https://tale.fyi/dead-link');
      expect(guest.stop).not.toHaveBeenCalled();
      release();
      await agentOpen;
    });

    it('keeps a later open off-screen when an earlier one settles first', async () => {
      const { owner, guest } = await setUp();
      const release = holdHeaders('https://tale.fyi/guess');
      statusFor.set('https://tale.fyi/guess', 404);
      const first = Promise.resolve(
        handlers.get('web-pane:open')!({ sender: owner }, 's1', guest.id, 'https://tale.fyi/first')
      );
      const second = Promise.resolve(
        handlers.get('web-pane:open')!({ sender: owner }, 's1', guest.id, 'https://tale.fyi/guess')
      );
      await first;
      release();

      await expect(second).resolves.toMatchObject({ status: 404, shown: false });
      expect(guest.url).toBe('https://tale.fyi/first');
    });

    it('leaves a missing image or script on the page alone', async () => {
      const { owner, guest } = await setUp();
      await handlers.get('web-pane:open')!({ sender: owner }, 's1', guest.id, 'https://tale.fyi/');
      const respond = vi.fn();

      onHeadersReceived!(
        {
          resourceType: 'image',
          webContentsId: guest.id,
          statusCode: 404,
          url: 'https://tale.fyi/missing.png',
        },
        respond
      );

      expect(respond).toHaveBeenCalledWith({});
      expect(guest.stop).not.toHaveBeenCalled();
    });
  });
});

function userActed(owner: FakeContents) {
  return owner.sent
    .map(({ payload }) => payload as WebPaneEvent)
    .filter((event) => (event.type as string) === 'userActed') as unknown as Array<{
    sessionId: string;
    kind: string;
    url?: string;
    at: number;
  }>;
}

async function openAsAgent() {
  const { owner, guest } = await setUp();
  await handlers.get('web-pane:open')!(
    { sender: owner },
    's1',
    guest.id,
    'https://shop.example/books?q=secret'
  );
  owner.sent = [];
  return { owner, guest };
}

describe("the web pane's user agent", () => {
  // Some sites refuse a browser that names Electron: Target's sign-in answered
  // 401 at the email step until the token was gone.
  it('leaves out Electron and keeps naming Skink', async () => {
    paneUserAgent = undefined;
    await setUp();

    expect(paneUserAgent).toBe(
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Skink/1.63.0 Chrome/156.0.8078.100 Safari/537.36'
    );
  });
});

describe("the user's own input in the web pane", () => {
  beforeEach(() => {
    contentsById.clear();
    statusFor.clear();
    heldHeaders.clear();
    onHeadersReceived = null;
    duringAct = () => {};
  });

  it.each([
    ['mouseDown', 'click'],
    ['rawKeyDown', 'type'],
    ['keyDown', 'type'],
    ['char', 'type'],
    ['mouseWheel', 'scroll'],
    ['gestureScrollBegin', 'scroll'],
    ['touchStart', 'touch'],
  ])('reports %s on the page as the user acting (%s)', async (type, kind) => {
    const { owner, guest } = await openAsAgent();

    // Right after the agent's open: inside the old grace window, still the user's.
    guest.emit('input-event', {}, { type });

    expect(userActed(owner)).toEqual([
      {
        type: 'userActed',
        sessionId: 's1',
        kind,
        url: 'https://shop.example/books',
        at: expect.any(Number),
      },
    ]);
  });

  it('ignores input that is only the pointer passing over', async () => {
    const { owner, guest } = await openAsAgent();

    for (const type of ['mouseMove', 'mouseEnter', 'mouseLeave', 'mouseUp', 'keyUp']) {
      guest.emit('input-event', {}, { type });
    }

    expect(userActed(owner)).toEqual([]);
  });

  it("doesn't count the input the agent's own act sends", async () => {
    const { owner, guest } = await openAsAgent();
    duringAct = (page) => {
      page.emit('input-event', {}, { type: 'mouseDown' });
      page.emit('input-event', {}, { type: 'char' });
    };

    await handlers.get('web-pane:act')!({ sender: owner }, 's1', 'https://shop.example', {
      do: 'click',
      ref: 'e1',
    });
    expect(userActed(owner)).toEqual([]);

    guest.emit('input-event', {}, { type: 'mouseDown' });
    expect(userActed(owner)).toHaveLength(1);
  });

  it('counts the address field, back, forward and reload as the user acting', async () => {
    const { owner, guest } = await openAsAgent();

    await handlers.get('web-pane:go')!({ sender: owner }, 's1', guest.id, 'https://amtrak.com/');
    await handlers.get('web-pane:navigate')!({ sender: owner }, 's1', 'back');
    await handlers.get('web-pane:navigate')!({ sender: owner }, 's1', 'forward');
    await handlers.get('web-pane:navigate')!({ sender: owner }, 's1', 'reload');

    // The address is where the user is going; back, forward and reload name the page they left.
    expect(userActed(owner).map(({ kind, url }) => [kind, url])).toEqual([
      ['address', 'https://amtrak.com/'],
      ['back', 'https://amtrak.com/'],
      ['forward', 'https://amtrak.com/'],
      ['reload', 'https://amtrak.com/'],
    ]);
  });

  it('keeps a query out of the address the user went to', async () => {
    const { owner, guest } = await openAsAgent();

    await handlers.get('web-pane:go')!(
      { sender: owner },
      's1',
      guest.id,
      'https://amtrak.com/search?from=NYP&to=WAS#top'
    );

    expect(userActed(owner).map((event) => event.url)).toEqual(['https://amtrak.com/search']);
  });

  it('reports a burst of input once, then again after a pause', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const { owner, guest } = await openAsAgent();
      for (let i = 0; i < 30; i++) guest.emit('input-event', {}, { type: 'mouseWheel' });
      expect(userActed(owner)).toHaveLength(1);

      vi.setSystemTime(Date.now() + 1500);
      guest.emit('input-event', {}, { type: 'mouseDown' });
      expect(userActed(owner).map((event) => event.kind)).toEqual(['scroll', 'click']);

      guest.url = 'https://shop.example/cart';
      guest.emit('input-event', {}, { type: 'mouseDown' });
      expect(userActed(owner).map((event) => [event.kind, event.url])).toEqual([
        ['scroll', 'https://shop.example/books'],
        ['click', 'https://shop.example/books'],
        ['click', 'https://shop.example/cart'],
      ]);
    } finally {
      vi.useRealTimers();
    }
  });
});
