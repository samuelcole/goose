import { EventEmitter } from 'node:events';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { WebPaneEvent } from './webPaneMain';

type Handler = (event: { sender: FakeContents }, ...args: unknown[]) => unknown;

const handlers = new Map<string, Handler>();
const appListeners = new Map<string, (...args: unknown[]) => void>();
const contentsById = new Map<number, FakeContents>();

class FakeContents extends EventEmitter {
  static nextId = 1;
  readonly id = FakeContents.nextId++;
  url = 'about:blank';
  title = '';
  hostWebContents: FakeContents | null = null;
  sent: Array<{ channel: string; payload: unknown }> = [];
  navigationHistory = { canGoBack: () => false, goBack: vi.fn(), goForward: vi.fn() };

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
  stop() {}
  reload() {}
  async loadURL(url: string) {
    this.emit('did-start-loading');
    this.url = url;
    this.title = new URL(url).hostname;
    this.emit('did-navigate', {}, url, 200);
    this.emit('did-stop-loading');
  }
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
    fromPartition: () => ({
      setPermissionRequestHandler: () => {},
      setPermissionCheckHandler: () => {},
      protocol: { handle: () => {} },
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
});
