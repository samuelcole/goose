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

    expect(userActed(owner).map((event) => event.kind)).toEqual([
      'address',
      'back',
      'forward',
      'reload',
    ]);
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
    } finally {
      vi.useRealTimers();
    }
  });
});
