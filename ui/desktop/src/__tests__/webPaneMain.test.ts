import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// webPaneMain.ts talks to Electron's main-process APIs directly, so this test
// replaces the whole module with small fakes that behave like the real thing
// just enough to drive the handlers under test (see utils/openExternalUrl.test.ts
// for the same local vi.mock('electron', ...) pattern). webPaneInspect.ts and
// webPaneAct.ts are deliberately Electron-free (see their own file comments),
// so they run unmocked; only actOn is stubbed, to control its timing without a
// real inspected page.

// vi.mock's factory is hoisted above the rest of the file, so anything it
// needs (the fake classes) has to be built inside vi.hoisted, self-contained:
// an ordinary import (even of Node's EventEmitter) isn't initialized yet at
// the point the hoisted block runs.
const { FakeWebContents, guests, appHooks } = vi.hoisted(() => {
  class MiniEmitter {
    private listeners = new Map<string, Array<(...args: unknown[]) => void>>();

    on(event: string, fn: (...args: unknown[]) => void): this {
      const fns = this.listeners.get(event) ?? [];
      fns.push(fn);
      this.listeners.set(event, fns);
      return this;
    }

    once(event: string, fn: (...args: unknown[]) => void): this {
      const wrapper = (...args: unknown[]) => {
        const fns = this.listeners.get(event);
        if (fns)
          this.listeners.set(
            event,
            fns.filter((f) => f !== wrapper)
          );
        fn(...args);
      };
      return this.on(event, wrapper);
    }

    off(event: string, fn: (...args: unknown[]) => void): this {
      this.listeners.set(
        event,
        (this.listeners.get(event) ?? []).filter((f) => f !== fn)
      );
      return this;
    }

    emit(event: string, ...args: unknown[]): boolean {
      for (const fn of [...(this.listeners.get(event) ?? [])]) fn(...args);
      return true;
    }
  }

  class FakeWebContents extends MiniEmitter {
    static nextId = 1;
    id = FakeWebContents.nextId++;
    url = 'about:blank';
    title = '';
    destroyed = false;
    // This suite doesn't assert on back/forward state; the fixed shape just
    // has to satisfy webPaneMain's own pruneNonWebHistory, which runs on every
    // did-navigate (see webPaneMain.test.ts for the real history tracking).
    navigationHistory = {
      length: () => 1,
      getActiveIndex: () => 0,
      getEntryAtIndex: () => null,
      canGoBack: () => false,
      canGoForward: () => false,
      goBack: vi.fn(),
      goForward: vi.fn(),
      removeEntryAtIndex: vi.fn(() => false),
    };
    send = vi.fn();
    setWindowOpenHandler = vi.fn();
    close = vi.fn();
    reload = vi.fn();
    getZoomFactor = () => 1;
    isLoading = () => false;

    setUrl(url: string, title = this.title) {
      this.url = url;
      this.title = title;
    }

    getURL() {
      return this.url;
    }

    getTitle() {
      return this.title;
    }

    isDestroyed() {
      return this.destroyed;
    }

    // Mirrors loadURL firing did-navigate before the promise settles, the way
    // Electron does: listeners attached synchronously inside an awaited call
    // still see the acting window that wraps that call.
    loadURL = vi.fn(async (url: string) => {
      this.setUrl(url);
      this.emit('did-navigate', {}, url, 200);
    });

    executeJavaScriptInIsolatedWorld = vi.fn(async () => ({}));
    stop = vi.fn();
    hostWebContents: FakeWebContents | null = null;
  }

  // The <webview> guests main has seen attach, and the app-level hook that
  // pins them (registerWebPaneIpc installs it on web-contents-created).
  const guests = new Map<number, FakeWebContents>();
  const appHooks: { webContentsCreated?: (event: unknown, contents: unknown) => void } = {};

  return { FakeWebContents, guests, appHooks };
});

type FakeWebContentsInstance = InstanceType<typeof FakeWebContents>;

vi.mock('electron', () => ({
  app: {
    on(event: string, fn: (event: unknown, contents: unknown) => void) {
      if (event === 'web-contents-created') appHooks.webContentsCreated = fn;
    },
  },
  webContents: { fromId: (id: number) => guests.get(id) },
  ipcMain: {
    handlers: new Map<string, (...args: unknown[]) => unknown>(),
    listeners: new Map<string, (...args: unknown[]) => void>(),
    handle(channel: string, listener: (...args: unknown[]) => unknown) {
      this.handlers.set(channel, listener);
    },
    on(channel: string, listener: (...args: unknown[]) => void) {
      this.listeners.set(channel, listener);
    },
  },
  BrowserWindow: {
    fromWebContents: () => ({
      contentView: { addChildView: vi.fn(), removeChildView: vi.fn() },
    }),
  },
  session: {
    fromPartition: () => ({
      getUserAgent: () => '',
      setUserAgent: vi.fn(),
      setPermissionRequestHandler: vi.fn(),
      setPermissionCheckHandler: vi.fn(),
      protocol: { handle: vi.fn() },
      webRequest: { onHeadersReceived: vi.fn() },
    }),
  },
}));

vi.mock('../webPaneAct', () => ({
  actOn: vi.fn(async () => ({ results: [] })),
  asActRequest: (request: unknown) => request,
  describeRefs: vi.fn(async () => []),
}));

vi.mock('../utils/logger', () => ({ default: { error: vi.fn() } }));

vi.mock('../webPaneInspect', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../webPaneInspect')>()),
  pointAt: vi.fn(),
  pointAtPassage: vi.fn(),
  clearHighlight: vi.fn(async () => {}),
}));

import { ipcMain } from 'electron';
import log from '../utils/logger';
import { clearHighlight, pointAt, pointAtPassage } from '../webPaneInspect';
import { actOn, type ActResult } from '../webPaneAct';
import { registerWebPaneIpc, type WebPaneEvent } from '../webPaneMain';

interface FakeIpcMain {
  handlers: Map<string, (...args: unknown[]) => unknown>;
  listeners: Map<string, (...args: unknown[]) => void>;
}

function fakeIpcMain(): FakeIpcMain {
  return ipcMain as unknown as FakeIpcMain;
}

function invoke(channel: string, event: unknown, ...args: unknown[]): unknown {
  const handler = fakeIpcMain().handlers.get(channel);
  if (!handler) throw new Error(`no handler registered for ${channel}`);
  return handler(event, ...args);
}

function send(channel: string, event: unknown, ...args: unknown[]): void {
  const listener = fakeIpcMain().listeners.get(channel);
  if (!listener) throw new Error(`no listener registered for ${channel}`);
  listener(event, ...args);
}

function observedEvents(
  owner: FakeWebContentsInstance
): Array<WebPaneEvent & { type: 'observed' }> {
  return owner.send.mock.calls
    .filter((call) => call[0] === 'web-pane:event' && (call[1] as WebPaneEvent).type === 'observed')
    .map((call) => call[1] as WebPaneEvent & { type: 'observed' });
}

async function openPane(
  owner: FakeWebContentsInstance,
  sessionId: string,
  url: string
): Promise<FakeWebContentsInstance> {
  // The renderer's <webview> attaches first, then the renderer names it to adopt.
  const page = new FakeWebContents();
  page.hostWebContents = owner;
  guests.set(page.id, page);
  appHooks.webContentsCreated?.({}, owner);
  owner.emit(
    'will-attach-webview',
    { preventDefault: vi.fn() },
    {},
    { src: 'about:blank', partition: 'persist:goose-web' }
  );
  owner.emit('did-attach-webview', {}, page);
  await invoke('web-pane:open', { sender: owner }, sessionId, page.id, url);
  return page;
}

function registerDocument(page: FakeWebContentsInstance, documentId: string): void {
  send('web-pane-page:document', { sender: page }, documentId, new URL(page.getURL()).host);
}

describe('webPaneMain observed events', () => {
  let owner: FakeWebContentsInstance;
  const sessionId = 's1';

  beforeEach(() => {
    vi.useFakeTimers();
    owner = new FakeWebContents();
    guests.clear();
    registerWebPaneIpc();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('ignores an observed event from a sender that is not a known pane page', () => {
    const stranger = new FakeWebContents();
    send('web-pane-page:observed', { sender: stranger }, 'doc-1', { kind: 'click', label: 'Buy' });
    expect(observedEvents(owner)).toHaveLength(0);
  });

  it('ignores an observed event whose document no longer matches the pane', async () => {
    const page = await openPane(owner, sessionId, 'https://shop.example/');
    registerDocument(page, 'doc-1');
    owner.send.mockClear();

    send('web-pane-page:observed', { sender: page }, 'doc-2-stale', {
      kind: 'click',
      label: 'Buy now',
    });
    expect(observedEvents(owner)).toHaveLength(0);

    send('web-pane-page:observed', { sender: page }, 'doc-1', { kind: 'click', label: 'Buy now' });
    expect(observedEvents(owner)).toHaveLength(1);
    expect(observedEvents(owner)[0].action).toMatchObject({ kind: 'click', label: 'Buy now' });
  });

  it('tags did-navigate fired while web-pane:open is in flight as the agent', async () => {
    const page = await openPane(owner, sessionId, 'https://shop.example/');
    void page;
    const navigate = observedEvents(owner).find((event) => event.action.kind === 'navigate');
    expect(navigate?.action.by).toBe('agent');
  });

  it('tags an action within 1.5s of the agent count returning to zero as the agent, and after that as the user', async () => {
    const page = await openPane(owner, sessionId, 'https://shop.example/');
    registerDocument(page, 'doc-1');
    owner.send.mockClear();

    send('web-pane-page:observed', { sender: page }, 'doc-1', {
      kind: 'click',
      label: 'Still agent',
    });
    expect(observedEvents(owner)[0].action.by).toBe('agent');

    owner.send.mockClear();
    vi.advanceTimersByTime(1501);
    send('web-pane-page:observed', { sender: page }, 'doc-1', { kind: 'click', label: 'Now user' });
    expect(observedEvents(owner)[0].action.by).toBe('user');
  });

  it('does not treat the toolbar reload (web-pane:navigate) as the agent acting', async () => {
    const page = await openPane(owner, sessionId, 'https://shop.example/');
    vi.advanceTimersByTime(1501); // past the open's own grace window
    owner.send.mockClear();

    invoke('web-pane:navigate', { sender: owner }, sessionId, 'reload');
    page.setUrl('https://shop.example/reloaded');
    page.emit('did-navigate', {}, page.getURL(), 200);

    const navigate = observedEvents(owner).find((event) => event.action.kind === 'navigate');
    expect(navigate?.action.by).toBe('user');
  });

  it('keeps web-pane:call-tool tagged as the agent until the page answers', async () => {
    const page = await openPane(owner, sessionId, 'https://shop.example/');
    registerDocument(page, 'doc-1');
    vi.advanceTimersByTime(1501);
    owner.send.mockClear();

    const resultPromise = invoke(
      'web-pane:call-tool',
      { sender: owner },
      sessionId,
      'doc-1',
      'call-1',
      'do_thing',
      {}
    );

    send('web-pane-page:observed', { sender: page }, 'doc-1', { kind: 'click', label: 'Mid call' });
    expect(observedEvents(owner).at(-1)?.action.by).toBe('agent');

    send('web-pane-page:call-result', { sender: page }, 'call-1', { text: 'ok', isError: false });
    await resultPromise;

    vi.advanceTimersByTime(1501);
    owner.send.mockClear();
    send('web-pane-page:observed', { sender: page }, 'doc-1', {
      kind: 'click',
      label: 'After call',
    });
    expect(observedEvents(owner).at(-1)?.action.by).toBe('user');
  });

  it('keeps web-pane:act tagged as the agent for the whole actOn call', async () => {
    const page = await openPane(owner, sessionId, 'https://shop.example/');
    registerDocument(page, 'doc-1');
    vi.advanceTimersByTime(1501);
    owner.send.mockClear();

    let resolveAct: ((value: ActResult) => void) | undefined;
    vi.mocked(actOn).mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveAct = resolve;
        })
    );

    const actPromise = invoke(
      'web-pane:act',
      { sender: owner },
      sessionId,
      'https://shop.example',
      {}
    );

    send('web-pane-page:observed', { sender: page }, 'doc-1', { kind: 'click', label: 'Mid act' });
    expect(observedEvents(owner).at(-1)?.action.by).toBe('agent');

    resolveAct?.({ results: [] } as unknown as ActResult);
    await actPromise;
  });

  it("logs Skink's own failure while acting, without what was typed", async () => {
    await openPane(owner, sessionId, 'https://shop.example/');
    vi.mocked(actOn).mockResolvedValueOnce({
      ok: false,
      reason: 'failed',
      error: 'Internal error',
    });
    const result = await invoke(
      'web-pane:act',
      { sender: owner },
      sessionId,
      'https://shop.example',
      {
        ref: 'e2',
        do: 'type',
        text: 'my secret words',
        expect: { role: 'textbox', name: 'Name' },
        approved: true,
      }
    );
    expect(result).toEqual({ ok: false, reason: 'failed' });
    expect(vi.mocked(log.error)).toHaveBeenCalledTimes(1);
    const logged = vi.mocked(log.error).mock.calls[0].join(' ');
    expect(logged).toMatch(/type/);
    expect(logged).toMatch(/Internal error/);
    expect(logged).not.toMatch(/secret/);
  });

  it("logs Skink's own failure while pointing, and keeps the error from the renderer", async () => {
    await openPane(owner, sessionId, 'https://shop.example/');
    vi.mocked(log.error).mockClear();
    vi.mocked(pointAt).mockResolvedValueOnce({
      ok: false,
      reason: 'failed',
      error: 'Internal error',
    });
    const result = await invoke(
      'web-pane:point',
      { sender: owner },
      sessionId,
      { ref: 'e1' },
      'https://shop.example'
    );
    expect(result).toEqual({ ok: false, reason: 'failed' });
    expect(vi.mocked(log.error).mock.calls[0].join(' ')).toMatch(/point.*Internal error/);
  });

  it('points at a quoted passage, and never logs the passage', async () => {
    const page = await openPane(owner, sessionId, 'https://shop.example/');
    vi.mocked(log.error).mockClear();
    vi.mocked(pointAtPassage).mockResolvedValueOnce({ ok: true });
    const result = await invoke(
      'web-pane:point',
      { sender: owner },
      sessionId,
      { text: 'the bridge southwest' },
      'https://shop.example'
    );
    expect(result).toEqual({ ok: true });
    expect(pointAtPassage).toHaveBeenCalledWith(
      page,
      expect.anything(),
      'the bridge southwest',
      'https://shop.example'
    );
    vi.mocked(pointAtPassage).mockResolvedValueOnce({
      ok: false,
      reason: 'failed',
      error: 'Internal error',
    });
    await invoke(
      'web-pane:point',
      { sender: owner },
      sessionId,
      { text: 'my secret words' },
      'https://shop.example'
    );
    expect(vi.mocked(log.error).mock.calls.join(' ')).not.toMatch(/secret/);
  });

  it('refuses a point that names neither a ref nor a passage', async () => {
    await openPane(owner, sessionId, 'https://shop.example/');
    for (const target of [null, 'e1', {}, { ref: 1 }]) {
      const result = await invoke(
        'web-pane:point',
        { sender: owner },
        sessionId,
        target,
        'https://shop.example'
      );
      expect(result).toEqual({ ok: false, reason: 'stale' });
    }
  });

  it("takes the agent's highlight down when the user scrolls, clicks or types in the page", async () => {
    const page = await openPane(owner, sessionId, 'https://shop.example/');
    vi.mocked(clearHighlight).mockClear();
    page.emit('input-event', {}, { type: 'mouseMove' });
    expect(clearHighlight).not.toHaveBeenCalled();
    page.emit('input-event', {}, { type: 'mouseWheel' });
    expect(clearHighlight).toHaveBeenCalledWith(page, expect.anything());
  });

  it("takes the agent's highlight down when the page navigates, in the document or to another", async () => {
    const page = await openPane(owner, sessionId, 'https://shop.example/');
    vi.mocked(clearHighlight).mockClear();
    page.emit('did-start-navigation', { isMainFrame: false, isSameDocument: false });
    expect(clearHighlight).not.toHaveBeenCalled();
    page.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false });
    expect(clearHighlight).toHaveBeenCalledTimes(1);
    page.emit('did-navigate-in-page', {}, 'https://shop.example/#reviews', true);
    expect(clearHighlight).toHaveBeenCalledTimes(2);
  });

  it('drops events over 20 observed events per second for one pane', async () => {
    const page = await openPane(owner, sessionId, 'https://shop.example/');
    registerDocument(page, 'doc-1');
    // The open itself used one slot of the current second's budget; move to a
    // fresh second so this test's 25 sends start with a clean budget.
    vi.advanceTimersByTime(1001);
    owner.send.mockClear();

    for (let i = 0; i < 25; i++) {
      send('web-pane-page:observed', { sender: page }, 'doc-1', { kind: 'click', label: `c${i}` });
    }
    expect(observedEvents(owner)).toHaveLength(20);
  });

  it('does not emit a duplicate navigate for the same URL back to back, and a title update alone does not count', async () => {
    const page = await openPane(owner, sessionId, 'https://shop.example/');
    owner.send.mockClear();

    page.emit('did-navigate', {}, page.getURL(), 200);
    expect(observedEvents(owner).filter((event) => event.action.kind === 'navigate')).toHaveLength(
      0
    );

    page.setUrl(page.getURL(), 'A new title');
    page.emit('page-title-updated', {}, 'A new title');
    expect(observedEvents(owner).filter((event) => event.action.kind === 'navigate')).toHaveLength(
      0
    );
  });

  it('emits a fresh navigate for a real repeat visit to the same URL more than 1s later', async () => {
    const page = await openPane(owner, sessionId, 'https://shop.example/');
    owner.send.mockClear();

    vi.advanceTimersByTime(1001);
    page.emit('did-navigate', {}, page.getURL(), 200);
    expect(observedEvents(owner).filter((event) => event.action.kind === 'navigate')).toHaveLength(
      1
    );
  });

  it('strips the query string, fragment and userinfo from a navigate URL (no secrets in addresses)', async () => {
    await openPane(
      owner,
      sessionId,
      'https://user:pass@shop.example/checkout?password=sekrit#frag'
    );
    const navigate = observedEvents(owner).find((event) => event.action.kind === 'navigate');
    expect(navigate?.action.url).toBe('https://shop.example/checkout');
  });

  it('strips the query string from a title that is still the page address (no secrets in titles)', async () => {
    const page = await openPane(owner, sessionId, 'http://127.0.0.1:4527/');
    registerDocument(page, 'doc-1');
    owner.send.mockClear();
    const leaky = 'http://127.0.0.1:4527/results?from=NYP&pin=hunter2-4417#x';
    (page as unknown as { url: string; title: string }).url = leaky;
    (page as unknown as { url: string; title: string }).title =
      '127.0.0.1:4527/results?from=NYP&pin=hunter2-4417#x';
    page.emit('did-navigate', {}, leaky, 200);
    send('web-pane-page:observed', { sender: page }, 'doc-1', { kind: 'click', label: 'Select' });
    const titles = observedEvents(owner).map((event) => event.action.title);
    expect(titles).toHaveLength(2);
    for (const title of titles) {
      expect(title).not.toContain('hunter2');
      expect(title).not.toContain('?');
    }
    expect(titles[0]).toBe('127.0.0.1:4527/results');
  });

  it('strips the query string from the URL stamped on an observed submit/choose/click', async () => {
    const page = await openPane(owner, sessionId, 'https://shop.example/login?password=sekrit');
    registerDocument(page, 'doc-1');
    owner.send.mockClear();

    send('web-pane-page:observed', { sender: page }, 'doc-1', { kind: 'click', label: 'Buy' });
    expect(observedEvents(owner)[0].action.url).toBe('https://shop.example/login');
  });

  it('ends the agent-acting attribution for a call-tool call when it is cancelled, even if the page never answers', async () => {
    const page = await openPane(owner, sessionId, 'https://shop.example/');
    registerDocument(page, 'doc-1');
    vi.advanceTimersByTime(1501);
    owner.send.mockClear();

    void invoke(
      'web-pane:call-tool',
      { sender: owner },
      sessionId,
      'doc-1',
      'call-1',
      'do_thing',
      {}
    );
    send('web-pane-page:observed', { sender: page }, 'doc-1', { kind: 'click', label: 'Mid call' });
    expect(observedEvents(owner).at(-1)?.action.by).toBe('agent');

    // The page never calls back with a result; cancelling must still end the
    // acting attribution so it doesn't stay tagged "agent" forever.
    invoke('web-pane:cancel-tool', { sender: owner }, sessionId, 'call-1');
    vi.advanceTimersByTime(1501);
    owner.send.mockClear();
    send('web-pane-page:observed', { sender: page }, 'doc-1', {
      kind: 'click',
      label: 'After cancel',
    });
    expect(observedEvents(owner).at(-1)?.action.by).toBe('user');
  });

  it('ends the agent-acting attribution for a call-tool call after a 120s cap, even if never cancelled or answered', async () => {
    const page = await openPane(owner, sessionId, 'https://shop.example/');
    registerDocument(page, 'doc-1');
    vi.advanceTimersByTime(1501);
    owner.send.mockClear();

    void invoke(
      'web-pane:call-tool',
      { sender: owner },
      sessionId,
      'doc-1',
      'call-1',
      'do_thing',
      {}
    );
    vi.advanceTimersByTime(120_001); // the cap ends the attribution...
    vi.advanceTimersByTime(1501); // ...and this clears the grace window it then starts
    owner.send.mockClear();
    send('web-pane-page:observed', { sender: page }, 'doc-1', {
      kind: 'click',
      label: 'After cap',
    });
    expect(observedEvents(owner).at(-1)?.action.by).toBe('user');
  });
});

describe('webPaneMain window.agent relay', () => {
  let owner: FakeWebContentsInstance;
  const sessionId = 's-agent';

  function agentRequests(): Array<WebPaneEvent & { type: 'agentRequest' }> {
    return owner.send.mock.calls
      .filter(
        (call) => call[0] === 'web-pane:event' && (call[1] as WebPaneEvent).type === 'agentRequest'
      )
      .map((call) => call[1] as WebPaneEvent & { type: 'agentRequest' });
  }

  function ask(page: FakeWebContentsInstance, documentId: string, kind: unknown, payload: unknown) {
    return invoke('web-pane-page:agent', { sender: page }, documentId, kind, payload) as Promise<
      Record<string, unknown>
    >;
  }

  beforeEach(() => {
    vi.useFakeTimers();
    owner = new FakeWebContents();
    guests.clear();
    registerWebPaneIpc();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('relays a request to the owning chat with the origin main saw, and returns the answer', async () => {
    const page = await openPane(owner, sessionId, 'https://tale.fyi/book');
    registerDocument(page, 'doc-1');
    const reply = ask(page, 'doc-1', 'request', {
      scopes: ['model:prompt'],
      reason: 'To help',
      origin: 'https://bank.example',
    });
    const [request] = agentRequests();
    expect(request).toMatchObject({
      sessionId,
      documentId: 'doc-1',
      origin: 'https://tale.fyi',
      request: { kind: 'request', scopes: ['model:prompt'], reason: 'To help' },
    });
    const answer = { granted: true, scopes: { 'model:prompt': 'granted-once' }, allowedTools: [] };
    await invoke('web-pane:agent-answer', { sender: owner }, sessionId, request.requestId, {
      ok: answer,
    });
    await expect(reply).resolves.toEqual({ ok: answer });
  });

  it('passes the chat’s refusal to the page as an error, not as a value', async () => {
    const page = await openPane(owner, sessionId, 'https://tale.fyi/');
    registerDocument(page, 'doc-1');
    const reply = ask(page, 'doc-1', 'mcp.register', { url: 'https://tale.fyi/mcp' });
    const { requestId } = agentRequests()[0];
    await invoke('web-pane:agent-answer', { sender: owner }, sessionId, requestId, {
      error: { code: 'ERR_PERMISSION_DENIED', message: 'Permission mcp:servers.register required' },
    });
    await expect(reply).resolves.toEqual({
      error: { code: 'ERR_PERMISSION_DENIED', message: 'Permission mcp:servers.register required' },
    });
  });

  it('turns an answer that is neither a value nor an error into ERR_NOT_AVAILABLE', async () => {
    const page = await openPane(owner, sessionId, 'https://tale.fyi/');
    registerDocument(page, 'doc-1');
    for (const answer of [{ granted: true }, null, { error: { code: 7 } }]) {
      const reply = ask(page, 'doc-1', 'list', {});
      const { requestId } = agentRequests().at(-1)!;
      await invoke('web-pane:agent-answer', { sender: owner }, sessionId, requestId, answer);
      await expect(reply).resolves.toMatchObject({ error: { code: 'ERR_NOT_AVAILABLE' } });
    }
  });

  it('relays a permissions list request', async () => {
    const page = await openPane(owner, sessionId, 'https://tale.fyi/');
    registerDocument(page, 'doc-1');
    void ask(page, 'doc-1', 'list', {});
    expect(agentRequests()[0]).toMatchObject({
      origin: 'https://tale.fyi',
      request: { kind: 'list' },
    });
  });

  it('refuses a sender that is not a pane page, or a stale document, without asking', async () => {
    const page = await openPane(owner, sessionId, 'https://tale.fyi/');
    registerDocument(page, 'doc-1');
    await expect(ask(new FakeWebContents(), 'doc-1', 'list', {})).resolves.toMatchObject({
      error: { code: 'ERR_NOT_AVAILABLE' },
    });
    await expect(ask(page, 'doc-old', 'list', {})).resolves.toMatchObject({
      error: { code: 'ERR_NOT_AVAILABLE' },
    });
    expect(agentRequests()).toHaveLength(0);
  });

  it('refuses malformed requests from the page world without asking', async () => {
    const page = await openPane(owner, sessionId, 'https://tale.fyi/');
    registerDocument(page, 'doc-1');
    for (const [kind, payload] of [
      ['steal', {}],
      ['request', null],
      ['request', { scopes: 'model:prompt' }],
      ['request', { scopes: [7] }],
      ['request', { scopes: Array.from({ length: 21 }, (_, i) => `s${i}`) }],
      ['request', { scopes: ['x'.repeat(65)] }],
      ['request', { scopes: ['model:prompt'], reason: 5 }],
    ] as const) {
      await expect(ask(page, 'doc-1', kind, payload)).resolves.toMatchObject({
        error: { code: 'ERR_INVALID_REQUEST' },
      });
    }
    expect(agentRequests()).toHaveLength(0);
  });

  it('clamps the site’s reason, since it is shown to the user', async () => {
    const page = await openPane(owner, sessionId, 'https://tale.fyi/');
    registerDocument(page, 'doc-1');
    void ask(page, 'doc-1', 'request', { scopes: ['model:prompt'], reason: 'r'.repeat(5000) });
    expect((agentRequests()[0].request as { reason: string }).reason).toHaveLength(300);
  });

  it('allows one open permission request per page at a time', async () => {
    const page = await openPane(owner, sessionId, 'https://tale.fyi/');
    registerDocument(page, 'doc-1');
    void ask(page, 'doc-1', 'request', { scopes: ['model:prompt'] });
    await expect(ask(page, 'doc-1', 'request', { scopes: ['model:tools'] })).resolves.toMatchObject(
      { error: { code: 'ERR_REQUEST_PENDING' } }
    );
    expect(agentRequests()).toHaveLength(1);
  });

  it('times out after five minutes and tells the chat to take the question down', async () => {
    const page = await openPane(owner, sessionId, 'https://tale.fyi/');
    registerDocument(page, 'doc-1');
    const reply = ask(page, 'doc-1', 'request', { scopes: ['model:prompt'] });
    const { requestId } = agentRequests()[0];
    vi.advanceTimersByTime(5 * 60_000);
    await expect(reply).resolves.toMatchObject({ error: { code: 'ERR_TIMEOUT' } });
    expect(owner.send).toHaveBeenCalledWith('web-pane:event', {
      type: 'agentRequestEnded',
      sessionId,
      documentId: 'doc-1',
    });
    // A late answer grants the page nothing: there is no one left to hear it.
    await invoke('web-pane:agent-answer', { sender: owner }, sessionId, requestId, {
      granted: true,
    });
  });

  it('drops a request when its page navigates away, and ignores a late answer', async () => {
    const page = await openPane(owner, sessionId, 'https://tale.fyi/');
    registerDocument(page, 'doc-1');
    const reply = ask(page, 'doc-1', 'request', { scopes: ['model:prompt'] });
    const { requestId } = agentRequests()[0];
    registerDocument(page, 'doc-2');
    await expect(reply).resolves.toMatchObject({ error: { code: 'ERR_NOT_AVAILABLE' } });
    await invoke('web-pane:agent-answer', { sender: owner }, sessionId, requestId, {
      granted: true,
    });
  });

  it('takes an answer only from the chat that owns the pane', async () => {
    const page = await openPane(owner, sessionId, 'https://tale.fyi/');
    registerDocument(page, 'doc-1');
    let settled = false;
    void ask(page, 'doc-1', 'list', {}).then(() => (settled = true));
    const { requestId } = agentRequests()[0];
    await invoke('web-pane:agent-answer', { sender: new FakeWebContents() }, sessionId, requestId, {
      origin: 'x',
    });
    await Promise.resolve();
    expect(settled).toBe(false);
  });
});

describe('webPaneMain window.agent relay limits', () => {
  let owner: FakeWebContentsInstance;
  const sessionId = 's-agent-limits';

  beforeEach(() => {
    vi.useFakeTimers();
    owner = new FakeWebContents();
    guests.clear();
    registerWebPaneIpc();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('caps how many window.agent requests a page can have waiting', async () => {
    const page = await openPane(owner, sessionId, 'https://tale.fyi/');
    registerDocument(page, 'doc-1');
    const replies = Array.from(
      { length: 40 },
      () =>
        invoke('web-pane-page:agent', { sender: page }, 'doc-1', 'list', {}) as Promise<
          Record<string, unknown>
        >
    );
    const relayed = owner.send.mock.calls.filter(
      (call) => call[0] === 'web-pane:event' && (call[1] as WebPaneEvent).type === 'agentRequest'
    );
    expect(relayed).toHaveLength(16);
    await expect(replies[39]).resolves.toMatchObject({ error: { code: 'ERR_TOO_MANY_REQUESTS' } });
  });

  it('strips direction-changing and invisible characters from the reason', async () => {
    const page = await openPane(owner, sessionId, 'https://tale.fyi/');
    registerDocument(page, 'doc-1');
    void invoke('web-pane-page:agent', { sender: page }, 'doc-1', 'request', {
      scopes: ['model:prompt'],
      reason: 'Read‮evil‬ this​⁦ book⁩',
    });
    const [call] = owner.send.mock.calls.filter(
      (c) => c[0] === 'web-pane:event' && (c[1] as WebPaneEvent).type === 'agentRequest'
    );
    expect((call[1] as { request: { reason: string } }).request.reason).toBe('Readevil this book');
  });
});

describe('webPaneMain window.agent.mcp.register relay', () => {
  let owner: FakeWebContentsInstance;
  const sessionId = 's-agent-mcp';

  beforeEach(() => {
    vi.useFakeTimers();
    owner = new FakeWebContents();
    guests.clear();
    registerWebPaneIpc();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function relayed() {
    return owner.send.mock.calls
      .filter((c) => c[0] === 'web-pane:event' && (c[1] as WebPaneEvent).type === 'agentRequest')
      .map((c) => (c[1] as { request: unknown }).request);
  }

  it('relays a register for a server on the page’s own origin', async () => {
    const page = await openPane(owner, sessionId, 'https://tale.fyi/read');
    registerDocument(page, 'doc-1');
    void invoke('web-pane-page:agent', { sender: page }, 'doc-1', 'mcp.register', {
      url: 'https://tale.fyi/mcp',
      name: 'Tale',
      tools: ['outline', 'outline'],
    });
    expect(relayed()).toEqual([
      { kind: 'mcp.register', url: 'https://tale.fyi/mcp', title: 'Tale', tools: ['outline'] },
    ]);
  });

  it('refuses another origin’s server or another transport before anyone is asked', async () => {
    const page = await openPane(owner, sessionId, 'https://tale.fyi/read');
    registerDocument(page, 'doc-1');
    for (const payload of [
      { url: 'https://evil.example/mcp' },
      { url: 'http://tale.fyi/mcp' },
      { url: 'https://tale.fyi/mcp', transport: 'sse' },
    ]) {
      await expect(
        invoke('web-pane-page:agent', { sender: page }, 'doc-1', 'mcp.register', payload)
      ).resolves.toMatchObject({ error: { code: 'ERR_PERMISSION_DENIED' } });
    }
    await expect(
      invoke('web-pane-page:agent', { sender: page }, 'doc-1', 'mcp.register', {
        url: 'https://tale.fyi/mcp',
        tools: Array.from({ length: 65 }, (_, i) => `t${i}`),
      })
    ).resolves.toMatchObject({ error: { code: 'ERR_INVALID_REQUEST' } });
    expect(relayed()).toEqual([]);
  });

  it('relays an unregister by server id', async () => {
    const page = await openPane(owner, sessionId, 'https://tale.fyi/read');
    registerDocument(page, 'doc-1');
    void invoke('web-pane-page:agent', { sender: page }, 'doc-1', 'mcp.unregister', {
      serverId: 'site_tale.fyi',
    });
    expect(relayed()).toEqual([{ kind: 'mcp.unregister', serverId: 'site_tale.fyi' }]);
  });
});

describe('webPaneMain LanguageModel relay', () => {
  let owner: FakeWebContentsInstance;
  const sessionId = 's-agent-lm';

  beforeEach(() => {
    vi.useFakeTimers();
    owner = new FakeWebContents();
    guests.clear();
    registerWebPaneIpc();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function relayed() {
    return owner.send.mock.calls
      .filter((c) => c[0] === 'web-pane:event' && (c[1] as WebPaneEvent).type === 'agentRequest')
      .map((c) => (c[1] as { request: unknown }).request);
  }

  async function pageAt(url: string) {
    const page = await openPane(owner, sessionId, url);
    registerDocument(page, 'doc-1');
    return (kind: string, payload: unknown) =>
      invoke('web-pane-page:agent', { sender: page }, 'doc-1', kind, payload) as Promise<
        Record<string, unknown>
      >;
  }

  it('relays each LanguageModel call with only text messages', async () => {
    const ask = await pageAt('https://tale.fyi/');
    void ask('lm.availability', { anything: 1 });
    void ask('lm.create', {
      initialPrompts: [
        { role: 'system', content: 'Be brief.', extra: 'dropped' },
        { role: 'user', content: 'Hi' },
      ],
    });
    void ask('lm.prompt', { sessionId: 'lm-1', messages: [{ role: 'user', content: 'Go' }] });
    void ask('lm.append', { sessionId: 'lm-1', messages: [{ role: 'assistant', content: 'Ok' }] });
    void ask('lm.clone', { sessionId: 'lm-1' });
    void ask('lm.destroy', { sessionId: 'lm-1' });
    expect(relayed()).toEqual([
      { kind: 'lm.availability' },
      {
        kind: 'lm.create',
        initialPrompts: [
          { role: 'system', content: 'Be brief.' },
          { role: 'user', content: 'Hi' },
        ],
      },
      { kind: 'lm.prompt', sessionId: 'lm-1', messages: [{ role: 'user', content: 'Go' }] },
      { kind: 'lm.append', sessionId: 'lm-1', messages: [{ role: 'assistant', content: 'Ok' }] },
      { kind: 'lm.clone', sessionId: 'lm-1' },
      { kind: 'lm.destroy', sessionId: 'lm-1' },
    ]);
  });

  it('refuses malformed LanguageModel calls without asking', async () => {
    const ask = await pageAt('https://tale.fyi/');
    for (const [kind, payload] of [
      ['lm.create', { initialPrompts: 'hi' }],
      ['lm.create', { initialPrompts: [{ role: 'tool', content: 'x' }] }],
      ['lm.create', { initialPrompts: [{ role: 'user', content: 5 }] }],
      ['lm.prompt', { messages: [{ role: 'user', content: 'x' }] }],
      ['lm.prompt', { sessionId: 'lm-1', messages: [] }],
      ['lm.prompt', { sessionId: 'x'.repeat(65), messages: [{ role: 'user', content: 'x' }] }],
      ['lm.prompt', { sessionId: 'lm-1', messages: [{ role: 'assistant', content: 'x' }] }],
      ['lm.prompt', { sessionId: 'lm-1', messages: [{ role: 'system', content: 'x' }] }],
      ['lm.append', { sessionId: 'lm-1', messages: [{ role: 'system', content: 'x' }] }],
      ['lm.clone', {}],
      ['lm.destroy', { sessionId: 7 }],
    ] as const) {
      await expect(ask(kind, payload)).resolves.toMatchObject({
        error: { code: 'ERR_INVALID_REQUEST' },
      });
    }
    expect(relayed()).toHaveLength(0);
  });

  it('refuses a prompt too large to send, before it reaches the chat', async () => {
    const ask = await pageAt('https://tale.fyi/');
    await expect(
      ask('lm.prompt', {
        sessionId: 'lm-1',
        messages: [{ role: 'user', content: 'x'.repeat(32_001) }],
      })
    ).resolves.toMatchObject({ error: { code: 'ERR_QUOTA_EXCEEDED' } });
    await expect(
      ask('lm.create', {
        initialPrompts: Array.from({ length: 65 }, () => ({ role: 'user', content: 'x' })),
      })
    ).resolves.toMatchObject({ error: { code: 'ERR_QUOTA_EXCEEDED' } });
    expect(relayed()).toHaveLength(0);
  });
});

describe('the first open of a fresh pane', () => {
  const sessionId = 's1';
  const url = 'https://shop.example/';

  // A just-attached <webview> is still loading its own about:blank. Electron's
  // loadURL, called then, settles when that load stops, before the real page
  // commits (reproduced against Electron itself: every time within ~30ms of
  // the attach).
  function freshGuest(owner: FakeWebContentsInstance) {
    const page = new FakeWebContents();
    page.hostWebContents = owner;
    guests.set(page.id, page);
    let initialLoad = true;
    page.url = '';
    page.isLoading = () => initialLoad;
    const finishInitialLoad = () => {
      if (!initialLoad) return;
      initialLoad = false;
      page.setUrl('about:blank');
      page.emit('did-stop-loading');
    };
    page.loadURL = vi.fn(async (target: string) => {
      const commit = () => {
        page.setUrl(target, 'Shop');
        page.emit('did-navigate', {}, target, 200);
      };
      if (initialLoad) {
        finishInitialLoad();
        setTimeout(commit, 5);
        return;
      }
      commit();
    });
    appHooks.webContentsCreated?.({}, owner);
    owner.emit(
      'will-attach-webview',
      { preventDefault: vi.fn() },
      {},
      { src: 'about:blank', partition: 'persist:goose-web' }
    );
    owner.emit('did-attach-webview', {}, page);
    return { page, finishInitialLoad };
  }

  beforeEach(() => {
    guests.clear();
    registerWebPaneIpc();
  });

  it("reports the page it opened, not the pane's own blank page still loading", async () => {
    const owner = new FakeWebContents();
    const { page, finishInitialLoad } = freshGuest(owner);
    const opening = invoke('web-pane:open', { sender: owner }, sessionId, page.id, url);
    setTimeout(finishInitialLoad, 10);
    expect(await opening).toMatchObject({ url, title: 'Shop' });
  });

  it("still opens the page if the pane's blank page never reports it stopped", async () => {
    vi.useFakeTimers();
    try {
      const owner = new FakeWebContents();
      const { page } = freshGuest(owner);
      page.isLoading = () => true;
      page.loadURL = vi.fn(async (target: string) => page.setUrl(target, 'Shop'));
      const opening = invoke('web-pane:open', { sender: owner }, sessionId, page.id, url);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(await opening).toMatchObject({ url });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('a page that sends the pane on while it loads', () => {
  const sessionId = 's1';
  const asked = 'https://www.google.com/search?q=oscars';
  const landed = 'https://www.google.com/search?q=oscars&sei=abc';

  // Electron's loadURL rejects with ERR_ABORTED the moment another main-frame
  // navigation starts before the load finishes, carrying that navigation's
  // URL; the pane then lands on it as usual (reproduced against Electron 45
  // with a script redirect while an image was still loading).
  function abortedError(url: string, code = 'ERR_ABORTED', errno = -3) {
    return Object.assign(new Error(`${code} (${errno}) loading '${url}'`), { code, errno, url });
  }

  function redirectingPage(owner: FakeWebContentsInstance) {
    const page = new FakeWebContents();
    page.hostWebContents = owner;
    guests.set(page.id, page);
    let loading = false;
    page.isLoading = () => loading;
    const navigate = (url: string, title: string) => {
      page.emit('did-start-navigation', { url, isMainFrame: true, isSameDocument: false });
      page.setUrl(url, title);
      page.emit('did-navigate', {}, url, 200);
    };
    const redirecting = vi.fn(async (target: string) => {
      loading = true;
      navigate(target, 'Redirecting');
      page.emit('did-start-navigation', { url: landed, isMainFrame: true, isSameDocument: false });
      setTimeout(() => {
        page.setUrl(landed, 'oscars - Google Search');
        page.emit('did-navigate', {}, landed, 200);
        loading = false;
        page.emit('did-stop-loading');
      }, 50);
      throw abortedError(landed);
    });
    page.loadURL = redirecting;
    appHooks.webContentsCreated?.({}, owner);
    owner.emit(
      'will-attach-webview',
      { preventDefault: vi.fn() },
      {},
      { src: 'about:blank', partition: 'persist:goose-web' }
    );
    owner.emit('did-attach-webview', {}, page);
    return { page, navigate, redirecting };
  }

  beforeEach(() => {
    vi.useFakeTimers();
    guests.clear();
    registerWebPaneIpc();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('reports the page the pane landed on, not ERR_ABORTED', async () => {
    const owner = new FakeWebContents();
    const { page } = redirectingPage(owner);
    const opening = invoke('web-pane:open', { sender: owner }, sessionId, page.id, asked);
    await vi.advanceTimersByTimeAsync(100);
    await expect(opening).resolves.toMatchObject({
      url: landed,
      title: 'oscars - Google Search',
      status: 200,
    });
  });

  it("does the same for the user's own address-field navigation", async () => {
    const owner = new FakeWebContents();
    const { page } = redirectingPage(owner);
    const going = invoke('web-pane:go', { sender: owner }, sessionId, page.id, asked);
    await vi.advanceTimersByTimeAsync(100);
    await expect(going).resolves.toMatchObject({ url: landed, title: 'oscars - Google Search' });
  });

  it('still fails an open that really failed', async () => {
    const owner = new FakeWebContents();
    const { page } = redirectingPage(owner);
    page.loadURL = vi.fn(async (target: string) => {
      page.emit('did-start-navigation', { url: target, isMainFrame: true, isSameDocument: false });
      page.emit('did-start-navigation', { url: landed, isMainFrame: true, isSameDocument: false });
      throw abortedError(target, 'ERR_NAME_NOT_RESOLVED', -105);
    });
    const opening = invoke('web-pane:open', { sender: owner }, sessionId, page.id, asked);
    (opening as Promise<unknown>).catch(() => {});
    await vi.advanceTimersByTimeAsync(100);
    await expect(opening).rejects.toMatchObject({ code: 'ERR_NAME_NOT_RESOLVED' });
  });

  it('still fails an aborted open that nothing replaced', async () => {
    const owner = new FakeWebContents();
    const { page } = redirectingPage(owner);
    // A response the pane turns into a download aborts the load in place.
    page.loadURL = vi.fn(async (target: string) => {
      page.emit('did-start-navigation', { url: target, isMainFrame: true, isSameDocument: false });
      throw abortedError(target);
    });
    const opening = invoke('web-pane:open', { sender: owner }, sessionId, page.id, asked);
    (opening as Promise<unknown>).catch(() => {});
    await vi.advanceTimersByTimeAsync(100);
    await expect(opening).rejects.toMatchObject({ code: 'ERR_ABORTED' });
  });

  it('still reports the page when only a frame inside it fails to load', async () => {
    const owner = new FakeWebContents();
    const { page } = redirectingPage(owner);
    page.on('did-start-navigation', (details) => {
      if ((details as { url: string }).url === landed) {
        setTimeout(
          () =>
            page.emit(
              'did-fail-load',
              {},
              -105,
              'ERR_NAME_NOT_RESOLVED',
              'https://ads.invalid/',
              false
            ),
          10
        );
      }
    });
    const opening = invoke('web-pane:open', { sender: owner }, sessionId, page.id, asked);
    await vi.advanceTimersByTimeAsync(100);
    await expect(opening).resolves.toMatchObject({ url: landed });
  });

  it('fails an open whose replacing navigation fails', async () => {
    const owner = new FakeWebContents();
    const { page } = redirectingPage(owner);
    const nowhere = 'http://nonexistent.invalid/x';
    // Reproduced against Electron 45: the replacement fails, then Chromium
    // commits its error page with no did-navigate.
    page.loadURL = vi.fn(async (target: string) => {
      page.isLoading = () => true;
      page.emit('did-start-navigation', { url: target, isMainFrame: true, isSameDocument: false });
      page.setUrl(target, 'Redirecting');
      page.emit('did-navigate', {}, target, 200);
      page.emit('did-start-navigation', { url: nowhere, isMainFrame: true, isSameDocument: false });
      setTimeout(() => {
        page.emit('did-fail-load', {}, -105, 'ERR_NAME_NOT_RESOLVED', nowhere, true);
        page.emit('did-fail-load', {}, -3, '', target, true);
        page.setUrl(nowhere, 'nonexistent.invalid/x');
        page.isLoading = () => false;
        page.emit('did-stop-loading');
      }, 50);
      throw abortedError(nowhere);
    });
    const opening = invoke('web-pane:open', { sender: owner }, sessionId, page.id, asked);
    (opening as Promise<unknown>).catch(() => {});
    await vi.advanceTimersByTimeAsync(100);
    await expect(opening).rejects.toMatchObject({ code: 'ERR_NAME_NOT_RESOLVED', url: nowhere });
  });

  it('reports the page even if the replacing load never says it stopped', async () => {
    const owner = new FakeWebContents();
    const { page } = redirectingPage(owner);
    page.loadURL = vi.fn(async (target: string) => {
      page.isLoading = () => true;
      page.emit('did-start-navigation', { url: target, isMainFrame: true, isSameDocument: false });
      page.emit('did-start-navigation', { url: landed, isMainFrame: true, isSameDocument: false });
      page.setUrl(landed, 'oscars - Google Search');
      throw abortedError(landed);
    });
    const opening = invoke('web-pane:open', { sender: owner }, sessionId, page.id, asked);
    await vi.advanceTimersByTimeAsync(60_000);
    await expect(opening).resolves.toMatchObject({ url: landed });
  });
});
