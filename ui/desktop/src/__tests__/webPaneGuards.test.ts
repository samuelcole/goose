// The web pane's page lockdown: what may attach as a pane's <webview>, the
// settings every attached page is pinned to, which page a window may take
// over, and the guards that keep a page's main frame on the web. These keep a
// compromised or buggy app window from turning a page into a way to read
// local files, so each test here should fail if its guard is weakened.
import { EventEmitter } from 'node:events';
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Handler = (event: { sender: FakeContents }, ...args: unknown[]) => unknown;
type ProtocolHandler = (request: unknown) => Response | Promise<Response>;
type PermissionRequestHandler = (
  contents: unknown,
  permission: string,
  callback: (granted: boolean) => void
) => void;
type PermissionCheckHandler = (contents: unknown, permission: string) => boolean;

const handlers = new Map<string, Handler>();
const appListeners = new Map<string, (...args: unknown[]) => void>();
const contentsById = new Map<number, FakeContents>();
const partitionsOpened: string[] = [];
const protocolHandlers = new Map<string, ProtocolHandler>();
let permissionRequestHandler: PermissionRequestHandler | null = null;
let permissionCheckHandler: PermissionCheckHandler | null = null;

class FakeContents extends EventEmitter {
  static nextId = 1;
  readonly id = FakeContents.nextId++;
  url = 'about:blank';
  destroyed = false;
  hostWebContents: FakeContents | null = null;
  // This suite doesn't assert on back/forward state; the fixed shape just
  // has to satisfy webPaneMain's own pruneNonWebHistory, which runs on every
  // did-navigate (see webPaneMain.test.ts for the real history tracking).
  navigationHistory = {
    length: () => 1,
    getActiveIndex: () => 0,
    getEntryAtIndex: () => null,
    canGoBack: () => false,
    goBack: vi.fn(),
    goForward: vi.fn(),
    removeEntryAtIndex: vi.fn(() => false),
  };
  stop = vi.fn();
  loadURL = vi.fn(async (url: string) => {
    this.url = url;
  });

  constructor() {
    super();
    contentsById.set(this.id, this);
  }
  getURL() {
    return this.url;
  }
  getTitle() {
    return '';
  }
  isDestroyed() {
    return this.destroyed;
  }
  isLoading() {
    return false;
  }
  send() {}
  setWindowOpenHandler() {}
}

vi.mock('electron', () => ({
  app: {
    on: (name: string, listener: (...args: unknown[]) => void) => appListeners.set(name, listener),
  },
  ipcMain: {
    handle: (channel: string, handler: Handler) => handlers.set(channel, handler),
    on: (channel: string, handler: Handler) => handlers.set(channel, handler),
  },
  session: {
    fromPartition: (partition: string) => {
      partitionsOpened.push(partition);
      return {
        getUserAgent: () => '',
        setUserAgent: () => {},
        setPermissionRequestHandler: (handler: PermissionRequestHandler) =>
          (permissionRequestHandler = handler),
        setPermissionCheckHandler: (handler: PermissionCheckHandler) =>
          (permissionCheckHandler = handler),
        protocol: {
          handle: (scheme: string, handler: ProtocolHandler) =>
            protocolHandlers.set(scheme, handler),
        },
        webRequest: { onHeadersReceived: () => {} },
      };
    },
  },
  // Looks a page up loosely, so a mangled id that names a real locked-down
  // page finds it here, and only main's own checks can refuse it.
  webContents: { fromId: (id: unknown) => contentsById.get(Math.trunc(Number(id))) },
}));

const PANE_PARTITION = 'persist:goose-web';

async function newWindow() {
  vi.resetModules();
  handlers.clear();
  appListeners.clear();
  const { registerWebPaneIpc } = await import('../webPaneMain');
  registerWebPaneIpc();
  const owner = new FakeContents();
  appListeners.get('web-contents-created')!({}, owner);
  return owner;
}

function attach(
  owner: FakeContents,
  params: { src: string; partition: string },
  webPreferences: Record<string, unknown> = {}
) {
  const event = { preventDefault: vi.fn() };
  owner.emit('will-attach-webview', event, webPreferences, params);
  const refused = event.preventDefault.mock.calls.length > 0;
  const guest = new FakeContents();
  guest.hostWebContents = owner;
  if (!refused) owner.emit('did-attach-webview', {}, guest);
  return { refused, webPreferences, guest };
}

function attachPane(owner: FakeContents) {
  return attach(owner, { src: 'about:blank', partition: PANE_PARTITION });
}

async function go(sender: FakeContents, sessionId: string, guestId: number, url: string) {
  return handlers.get('web-pane:go')!({ sender }, sessionId, guestId, url);
}

const nextTask = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  contentsById.clear();
  partitionsOpened.length = 0;
  protocolHandlers.clear();
  permissionRequestHandler = null;
  permissionCheckHandler = null;
});

describe('what may attach as a web pane', () => {
  it.each([
    ['a page other than a blank one', { src: 'https://example.com/', partition: PANE_PARTITION }],
    ['a local file', { src: 'file:///etc/passwd', partition: PANE_PARTITION }],
    ['a blank page in another profile', { src: 'about:blank', partition: 'persist:other' }],
    ['a blank page in the default profile', { src: 'about:blank', partition: '' }],
  ])('refuses %s, and leaves its settings alone', async (_name, params) => {
    const owner = await newWindow();
    const asked = { nodeIntegration: true };

    const { refused, webPreferences } = attach(owner, params, asked);

    expect(refused).toBe(true);
    expect(webPreferences).toEqual({ nodeIntegration: true });
  });

  it('lets a blank page in the web pane profile attach', async () => {
    const owner = await newWindow();

    expect(attachPane(owner).refused).toBe(false);
  });
});

describe('the settings an attached page gets', () => {
  it('pins them, whatever the page asked for', async () => {
    const owner = await newWindow();

    const { webPreferences } = attach(
      owner,
      { src: 'about:blank', partition: PANE_PARTITION },
      {
        partition: 'persist:other',
        preload: '/tmp/evil-preload.js',
        nodeIntegration: true,
        nodeIntegrationInSubFrames: true,
        nodeIntegrationInWorker: true,
        contextIsolation: false,
        sandbox: false,
        webviewTag: true,
        webSecurity: false,
        allowRunningInsecureContent: true,
        experimentalFeatures: true,
      }
    );

    expect(webPreferences).toEqual({
      partition: PANE_PARTITION,
      preload: expect.stringMatching(/[/\\]webPanePreload\.js$/),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      nodeIntegrationInSubFrames: false,
      webviewTag: false,
      webSecurity: true,
      autoplayPolicy: 'no-user-gesture-required',
      backgroundThrottling: false,
    });
  });
});

describe('the profile an attached page runs in', () => {
  it.each(['file:///etc/passwd', 'file:///Users/', 'file://localhost/etc/hosts'])(
    "refuses a local file in the page's profile: %s",
    async (url) => {
      const owner = await newWindow();
      attachPane(owner);

      expect(partitionsOpened).toEqual([PANE_PARTITION]);
      const response = await protocolHandlers.get('file')!({ url });
      expect(response.status).toBe(403);
    }
  );

  it('grants a page only a clipboard write and full screen', async () => {
    const owner = await newWindow();
    attachPane(owner);

    const asked = (permission: string) => {
      let granted: boolean | undefined;
      permissionRequestHandler!({}, permission, (answer) => (granted = answer));
      return granted;
    };
    for (const permission of ['clipboard-sanitized-write', 'fullscreen']) {
      expect(asked(permission)).toBe(true);
      expect(permissionCheckHandler!({}, permission)).toBe(true);
    }
    for (const permission of ['media', 'geolocation', 'notifications', 'clipboard-read']) {
      expect(asked(permission)).toBe(false);
      expect(permissionCheckHandler!({}, permission)).toBe(false);
    }
  });
});

describe('what a window may ask a pane to load', () => {
  it.each([
    ['web-pane:go', 'file:///etc/passwd'],
    ['web-pane:go', 'data:text/html,<p>hi</p>'],
    ['web-pane:open', 'file:///etc/passwd'],
    ['web-pane:open', 'chrome://settings/'],
    ['web-pane:open', 'javascript:alert(1)'],
  ])('%s refuses %s before touching the page', async (channel, url) => {
    const owner = await newWindow();
    const { guest } = attachPane(owner);

    await expect(
      (async () => handlers.get(channel)!({ sender: owner }, 's1', guest.id, url))()
    ).rejects.toThrow(/http and https/);
    expect(guest.loadURL).not.toHaveBeenCalled();
  });
});

describe('which page a window may take over', () => {
  it('takes over a page that was locked down and belongs to it', async () => {
    const owner = await newWindow();
    const { guest } = attachPane(owner);

    await go(owner, 's1', guest.id, 'https://example.com/');

    expect(guest.loadURL).toHaveBeenCalledWith('https://example.com/');
  });

  it('refuses a page that never went through the lockdown', async () => {
    const owner = await newWindow();
    const unpinned = new FakeContents();
    unpinned.hostWebContents = owner;

    await expect(go(owner, 's1', unpinned.id, 'https://example.com/')).rejects.toThrow(/not ready/);
    expect(unpinned.loadURL).not.toHaveBeenCalled();
  });

  it('refuses a locked-down page that belongs to another window', async () => {
    const owner = await newWindow();
    const { guest } = attachPane(owner);
    const other = new FakeContents();

    await expect(go(other, 's1', guest.id, 'https://example.com/')).rejects.toThrow(/not ready/);
    expect(guest.loadURL).not.toHaveBeenCalled();
  });

  it("refuses a page that is already another chat's pane", async () => {
    const owner = await newWindow();
    const { guest } = attachPane(owner);
    await go(owner, 's1', guest.id, 'https://example.com/');

    await expect(go(owner, 's2', guest.id, 'https://example.org/')).rejects.toThrow(/not ready/);
    expect(guest.loadURL).not.toHaveBeenCalledWith('https://example.org/');
  });

  it('refuses a page that is gone', async () => {
    const owner = await newWindow();
    const { guest } = attachPane(owner);
    guest.emit('destroyed');

    await expect(go(owner, 's1', guest.id, 'https://example.com/')).rejects.toThrow(/not ready/);
  });

  it.each([
    ['as a string', (id: number) => String(id)],
    ['with a fraction', (id: number) => id + 0.5],
  ])(
    'refuses a page id that is not a whole number, even one naming a locked-down page %s',
    async (_name, mangle) => {
      const owner = await newWindow();
      const { guest } = attachPane(owner);

      await expect(
        go(owner, 's1', mangle(guest.id) as number, 'https://example.com/')
      ).rejects.toThrow(/not ready/);
      expect(guest.loadURL).not.toHaveBeenCalled();
    }
  );
});

describe("keeping an attached page's main frame on the web", () => {
  const offTheWeb = [
    'file:///etc/passwd',
    'chrome://settings/',
    'data:text/html,<p>hi</p>',
    'javascript:alert(1)',
    'devtools://devtools/bundled/inspector.html',
  ];

  describe('a link or a script the page follows', () => {
    it.each(offTheWeb)('is stopped before it starts: %s', async (url) => {
      const owner = await newWindow();
      const { guest } = attachPane(owner);
      const event = { preventDefault: vi.fn() };

      guest.emit('will-navigate', event, url);

      expect(event.preventDefault).toHaveBeenCalled();
    });

    it.each(['https://example.com/', 'http://localhost:8080/'])(
      'goes ahead on the web: %s',
      async (url) => {
        const owner = await newWindow();
        const { guest } = attachPane(owner);
        const event = { preventDefault: vi.fn() };

        guest.emit('will-navigate', event, url);

        expect(event.preventDefault).not.toHaveBeenCalled();
      }
    );
  });

  describe("a load started through the <webview>'s own API", () => {
    it.each(offTheWeb)('is stopped once it starts: %s', async (url) => {
      const owner = await newWindow();
      const { guest } = attachPane(owner);

      guest.emit('did-start-navigation', { url, isMainFrame: true, isSameDocument: false });
      await nextTask();

      expect(guest.stop).toHaveBeenCalledTimes(1);
    });

    // Electron 45 crashes the whole app when a page is stopped from inside
    // its own did-start-navigation event.
    it('is never stopped inside the navigation event itself', async () => {
      const owner = await newWindow();
      const { guest } = attachPane(owner);

      guest.emit('did-start-navigation', {
        url: 'file:///etc/passwd',
        isMainFrame: true,
        isSameDocument: false,
      });

      expect(guest.stop).not.toHaveBeenCalled();
      await nextTask();
      expect(guest.stop).toHaveBeenCalledTimes(1);
    });

    it('leaves a page that is gone by then alone', async () => {
      const owner = await newWindow();
      const { guest } = attachPane(owner);

      guest.emit('did-start-navigation', {
        url: 'file:///etc/passwd',
        isMainFrame: true,
        isSameDocument: false,
      });
      guest.destroyed = true;
      await nextTask();

      expect(guest.stop).not.toHaveBeenCalled();
    });

    it.each([
      ['a web page', { url: 'https://example.com/', isMainFrame: true, isSameDocument: false }],
      ["the pane's blank page", { url: 'about:blank', isMainFrame: true, isSameDocument: false }],
      [
        'a frame inside the page',
        { url: 'data:text/html,x', isMainFrame: false, isSameDocument: false },
      ],
      [
        'a move within the page',
        { url: 'data:text/html,x', isMainFrame: true, isSameDocument: true },
      ],
    ])('lets %s load', async (_name, details) => {
      const owner = await newWindow();
      const { guest } = attachPane(owner);

      guest.emit('did-start-navigation', details);
      await nextTask();

      expect(guest.stop).not.toHaveBeenCalled();
    });

    it.each(offTheWeb)('is blanked if it lands anyway: %s', async (url) => {
      const owner = await newWindow();
      const { guest } = attachPane(owner);

      guest.emit('did-navigate', {}, url, 200);

      expect(guest.loadURL).toHaveBeenCalledWith('about:blank');
    });

    it.each(['https://example.com/', 'about:blank'])(
      'leaves a page that landed on %s',
      async (url) => {
        const owner = await newWindow();
        const { guest } = attachPane(owner);

        guest.emit('did-navigate', {}, url, 200);

        expect(guest.loadURL).not.toHaveBeenCalled();
      }
    );
  });
});
