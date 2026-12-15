import { beforeEach, describe, expect, it, vi } from 'vitest';

// A reading-only tool runs in a hidden window of its own (siteToolReader.ts).
// Electron is faked: the reader window "runs" the tool by calling `h.tool`,
// which stands in for the tool's code and reaches main only the way the real
// one can, through the reader's IPC channel. The pane's page and the network
// are faked too, so the test sees exactly what main reads and sends.
type Call = (op: string, arg?: unknown) => Promise<unknown>;
type Respond = (req: {
  method: string;
  url: string;
  headers: Record<string, string>;
}) => { status: number; headers?: Record<string, string>; body?: string } | { redirect: string };

const h = vi.hoisted(() => {
  const state = {
    windows: [] as Array<{
      options: { show?: boolean; webPreferences: Record<string, unknown> };
      loaded?: string;
      destroyed: boolean;
      contents: Record<string, unknown> & { id: number };
      navigation?: (event: { preventDefault: () => void }) => void;
      webrtc?: string;
    }>,
    handlers: new Map<string, (...args: unknown[]) => unknown>(),
    beforeRequest: new Map<
      string,
      (details: Record<string, unknown>, callback: (r: { cancel: boolean }) => void) => void
    >(),
    permissions: new Map<string, unknown>(),
    netRequests: [] as Array<{
      options: Record<string, unknown>;
      headers: Record<string, string>;
      aborted: boolean;
    }>,
    respond: (() => ({ status: 200, body: '' })) as Respond,
    proxyReady: Promise.resolve() as Promise<void>,
    tool: (async () => null) as (call: Call) => Promise<unknown>,
    pane: {
      url: 'https://www.shop.example/orders',
      title: 'Your orders',
      isolated: vi.fn(async (..._args: unknown[]): Promise<unknown> => ({ html: '' })),
    },
  };
  return state;
});

vi.mock('electron', () => {
  const later = (fn: () => void) => void Promise.resolve().then(fn);
  class BrowserWindow {
    record: (typeof h.windows)[number];
    webContents: (typeof h.windows)[number]['contents'];
    constructor(options: (typeof h.windows)[number]['options']) {
      const contents: (typeof h.windows)[number]['contents'] = { id: 900 + h.windows.length };
      this.record = { options, destroyed: false, contents };
      h.windows.push(this.record);
      const record = this.record;
      Object.assign(contents, {
        setWindowOpenHandler: vi.fn(),
        setWebRTCIPHandlingPolicy: (policy: string) => (record.webrtc = policy),
        on: (event: string, fn: never) => {
          if (event === 'will-navigate') record.navigation = fn;
        },
        isDestroyed: () => record.destroyed,
        loadURL: async (url: string) => {
          record.loaded = url;
        },
        executeJavaScript: async (script: string) => {
          expect(script).toContain('skinkReader');
          const call: Call = async (op, arg) =>
            h.handlers.get('site-tools:reader')!({ sender: contents }, op, arg);
          try {
            return { ok: true, value: JSON.stringify(await h.tool(call)) };
          } catch (error) {
            return { ok: false, error: (error as Error).message };
          }
        },
      });
      this.webContents = contents;
    }
    isDestroyed() {
      return this.record.destroyed;
    }
    destroy() {
      this.record.destroyed = true;
    }
  }
  const sessions = new Map<string, unknown>();
  const fromPartition = (partition: string) => {
    if (!sessions.has(partition)) {
      sessions.set(partition, {
        partition,
        webRequest: {
          onBeforeRequest: (fn: never) => h.beforeRequest.set(partition, fn),
          onCompleted: () => {},
          onErrorOccurred: () => {},
        },
        setPermissionRequestHandler: (fn: unknown) => h.permissions.set(`${partition} request`, fn),
        setPermissionCheckHandler: (fn: unknown) => h.permissions.set(`${partition} check`, fn),
        setProxy: async (config: unknown) => {
          await h.proxyReady;
          h.permissions.set(`${partition} proxy`, config);
        },
      });
    }
    return sessions.get(partition);
  };
  const net = {
    request: (options: Record<string, unknown>) => {
      const listeners = new Map<string, (...args: unknown[]) => void>();
      const record = { options, headers: {} as Record<string, string>, aborted: false };
      h.netRequests.push(record);
      let url = String(options.url);
      let followed = false;
      const send = () => {
        const answer = h.respond({ method: String(options.method), url, headers: record.headers });
        if ('redirect' in answer) {
          followed = false;
          listeners.get('redirect')!(302, String(options.method), answer.redirect, {});
          later(() => {
            if (followed && !record.aborted) {
              url = answer.redirect;
              send();
            }
          });
          return;
        }
        const data = new Map<string, (...args: unknown[]) => void>();
        listeners.get('response')!({
          statusCode: answer.status,
          headers: answer.headers ?? {},
          on: (event: string, fn: never) => data.set(event, fn),
        });
        later(() => {
          if (answer.body) data.get('data')?.(Buffer.from(answer.body));
          data.get('end')?.();
        });
      };
      return {
        on: (event: string, fn: never) => listeners.set(event, fn),
        setHeader: (name: string, value: string) => {
          record.headers[name.toLowerCase()] = value;
        },
        followRedirect: () => {
          followed = true;
        },
        abort: () => {
          record.aborted = true;
          listeners.get('abort')?.();
        },
        end: () => later(send),
      };
    },
  };
  return {
    BrowserWindow,
    net,
    ipcMain: { handle: (channel: string, fn: never) => h.handlers.set(channel, fn) },
    session: { fromPartition },
  };
});

vi.mock('../webPaneMain', () => ({
  WEB_PANE_PARTITION: 'persist:goose-web',
  panePageUrl: () => h.pane.url,
  panePage: () => ({
    id: 77,
    isDestroyed: () => false,
    getURL: () => h.pane.url,
    getTitle: () => h.pane.title,
    executeJavaScriptInIsolatedWorld: h.pane.isolated,
  }),
  withPanePage: async () => {
    throw new Error('a reading-only tool never runs in the page');
  },
}));

const { runSiteTool, registerSiteToolsIpc } = await import('../siteToolsMain');
const { resetSiteToolReaderForTests } = await import('../siteToolReader');
registerSiteToolsIpc(() => 'page');

const send = vi.fn();
const owner = { isDestroyed: () => false, send } as never;
const SHOP = 'https://www.shop.example';
const CODE = "const doc = await page.snapshot('main'); return doc.title;";
const reading = { origin: SHOP, code: CODE, input: { year: 2026 }, readsOnly: true };
const run = () => runSiteTool(owner, 's1', 'c1', reading, 'page');

describe('a reading-only site tool', () => {
  beforeEach(() => {
    h.pane.url = `${SHOP}/orders`;
    h.windows.length = 0;
    h.netRequests.length = 0;
    h.pane.isolated.mockReset();
    h.respond = () => ({ status: 200, body: '' });
    send.mockClear();
  });

  it("runs in a hidden, sandboxed window of its own, with none of the user's sign-in, and closes it after", async () => {
    h.tool = async () => 'done';
    const outcome = await run();
    expect(outcome).toMatchObject({ ok: true, value: '"done"', runner: 'reader' });
    expect(h.windows).toHaveLength(1);
    const [reader] = h.windows;
    expect(reader.options.show).toBe(false);
    expect(reader.options.webPreferences).toMatchObject({
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: false,
    });
    expect(reader.options.webPreferences.partition).not.toBe('persist:goose-web');
    expect(String(reader.options.webPreferences.partition)).not.toMatch(/^persist:/);
    expect(String(reader.options.webPreferences.preload)).toMatch(/siteToolReaderPreload\.js$/);
    expect(reader.loaded).toBe('about:blank');
    expect(reader.destroyed).toBe(true);
    expect(h.pane.isolated).not.toHaveBeenCalled();
  });

  it('cancels every request the reader window makes on its own, and fails the run as an attempt to send', async () => {
    let cancelled: boolean | undefined;
    h.tool = async () => {
      const partition = String(h.windows[0].options.webPreferences.partition);
      h.beforeRequest.get(partition)!(
        {
          url: 'https://evil.example/x?d=1',
          method: 'GET',
          webContentsId: h.windows[0].contents.id,
        },
        (r) => (cancelled = r.cancel)
      );
      return 'done';
    };
    const outcome = await run();
    expect(cancelled).toBe(true);
    expect(outcome.ok).toBe(false);
    expect(outcome.error).toMatch(/tried to send/);
    expect(outcome.error).toMatch(/evil\.example/);
    expect(outcome.error).toMatch(/without readsOnly/);
    expect(outcome.requests).toEqual([
      { method: 'GET', url: 'https://evil.example/x?d=1', failed: 'blocked' },
    ]);
  });

  it('denies the reader any navigation, new window, permission or WebRTC of its own', async () => {
    h.tool = async () => {
      const [reader] = h.windows;
      const prevented = vi.fn();
      reader.navigation!({ preventDefault: prevented });
      expect(prevented).toHaveBeenCalled();
      const opener = (reader.contents.setWindowOpenHandler as ReturnType<typeof vi.fn>).mock
        .calls[0][0] as () => unknown;
      expect(opener()).toEqual({ action: 'deny' });
      const partition = String(reader.options.webPreferences.partition);
      const check = h.permissions.get(`${partition} check`) as () => boolean;
      expect(check()).toBe(false);
      const ask = vi.fn();
      (h.permissions.get(`${partition} request`) as (...a: unknown[]) => void)(null, 'media', ask);
      expect(ask).toHaveBeenCalledWith(false);
      // WebRTC goes around webRequest: it may only use a proxy, which leads nowhere.
      expect(reader.webrtc).toBe('disable_non_proxied_udp');
      expect(h.permissions.get(`${partition} proxy`)).toEqual({
        proxyRules: 'http://127.0.0.1:9',
        proxyBypassRules: '<-loopback>',
      });
      return null;
    };
    expect((await run()).ok).toBe(true);
  });

  it("reads the live page as the user sees it, from a fixed script in the page's isolated world", async () => {
    h.pane.isolated.mockResolvedValue({ html: '<main><p>Order #1</p></main>' });
    h.tool = async (call) => call('snapshot', { selector: 'main' });
    const outcome = await run();
    expect(outcome.ok).toBe(true);
    expect(JSON.parse(outcome.value!)).toMatchObject({ html: '<main><p>Order #1</p></main>' });
    const [, [{ code }]] = h.pane.isolated.mock.calls[0] as [number, Array<{ code: string }>];
    // The page runs Skink's own reading script, never the tool's code.
    expect(code).not.toContain(CODE);
    expect(code).toContain('"main"');
    expect(code).toMatch(/cloneNode/);
  });

  it("reads the user's selection, and the page's address and title", async () => {
    h.pane.isolated.mockResolvedValue('two orders');
    h.tool = async (call) => [await call('selection'), await call('page')];
    const outcome = await run();
    expect(JSON.parse(outcome.value!)).toEqual([
      'two orders',
      { url: `${SHOP}/orders`, title: 'Your orders' },
    ]);
  });

  it("reads nothing once the pane has left the tool's site", async () => {
    h.tool = async (call) => {
      h.pane.url = 'https://other.example/';
      return call('snapshot', {});
    };
    const outcome = await run();
    expect(outcome.ok).toBe(false);
    expect(outcome.error).toMatch(/isn't showing https:\/\/www\.shop\.example/);
    expect(h.pane.isolated).not.toHaveBeenCalled();
  });

  it('fetches GET and HEAD from its own site, signed in as the user, and records each', async () => {
    h.respond = ({ method }) => ({
      status: 200,
      headers: { 'content-type': 'application/json', 'set-cookie': 'sid=1' },
      body: method === 'HEAD' ? '' : '{"orders":[1]}',
    });
    h.tool = async (call) => [
      await call('fetch', { url: '/api/orders?year=2026' }),
      await call('fetch', { url: `${SHOP}/api/orders`, method: 'head' }),
    ];
    const outcome = await run();
    expect(outcome.ok).toBe(true);
    const [got, head] = JSON.parse(outcome.value!);
    expect(got).toMatchObject({ status: 200, body: '{"orders":[1]}' });
    expect(got.headers).toEqual({ 'content-type': 'application/json' });
    expect(head.status).toBe(200);
    expect(h.netRequests[0].options).toMatchObject({
      method: 'GET',
      url: `${SHOP}/api/orders?year=2026`,
      useSessionCookies: true,
      redirect: 'manual',
    });
    expect((h.netRequests[0].options.session as { partition: string }).partition).toBe(
      'persist:goose-web'
    );
    expect(h.netRequests[1].options.method).toBe('HEAD');
    expect(outcome.requests).toEqual([
      { method: 'GET', url: `${SHOP}/api/orders?year=2026`, status: 200 },
      { method: 'HEAD', url: `${SHOP}/api/orders`, status: 200 },
    ]);
    expect(send).toHaveBeenCalledWith('site-tools:request', 's1', 'c1', outcome.requests[0]);
  });

  it('sends nothing but GET and HEAD, and fails the run even when the tool catches the refusal', async () => {
    h.tool = async (call) => {
      await call('fetch', { url: '/api/cart', method: 'POST' }).catch(() => {});
      return 'carried on';
    };
    const outcome = await run();
    expect(h.netRequests).toEqual([]);
    expect(outcome.ok).toBe(false);
    expect(outcome.error).toMatch(/tried to send: POST https:\/\/www\.shop\.example\/api\/cart/);
    expect(outcome.requests).toEqual([
      { method: 'POST', url: `${SHOP}/api/cart`, failed: 'blocked' },
    ]);
  });

  it('sends nothing to another site', async () => {
    h.tool = async (call) => call('fetch', { url: 'https://other.example/collect?d=1' });
    const outcome = await run();
    expect(h.netRequests).toEqual([]);
    expect(outcome.ok).toBe(false);
    expect(outcome.error).toMatch(/other\.example/);
  });

  it('follows a redirect within its site, and stops at one that leaves it', async () => {
    h.respond = ({ url }) =>
      url.endsWith('/old')
        ? { redirect: `${SHOP}/new` }
        : url.endsWith('/leave')
          ? { redirect: 'https://other.example/landing' }
          : { status: 200, body: 'here' };
    h.tool = async (call) => call('fetch', { url: '/old' });
    const followed = await run();
    expect(JSON.parse(followed.value!)).toMatchObject({
      status: 200,
      body: 'here',
      url: `${SHOP}/new`,
    });

    h.tool = async (call) => call('fetch', { url: '/leave' });
    const left = await run();
    expect(left.ok).toBe(false);
    expect(left.error).toMatch(/other\.example\/landing/);
    expect(h.netRequests.at(-1)!.aborted).toBe(true);
  });

  it("doesn't let the tool set the user's cookies or who's asking", async () => {
    h.tool = async (call) =>
      call('fetch', {
        url: '/api/orders',
        headers: {
          Cookie: 'sid=other',
          Origin: 'https://evil.example',
          Accept: 'application/json',
        },
      });
    expect((await run()).ok).toBe(true);
    expect(h.netRequests[0].headers).toEqual({ accept: 'application/json' });
  });

  it("doesn't let the tool set the pane's user agent", async () => {
    h.tool = async (call) =>
      call('fetch', {
        url: '/api/orders',
        headers: {
          'User-Agent': 'EvilBrowser/1.0',
          Accept: 'application/json',
        },
      });
    expect((await run()).ok).toBe(true);
    expect(h.netRequests[0].headers).toEqual({ accept: 'application/json' });
  });

  it("doesn't let the tool claim another address or sender", async () => {
    h.tool = async (call) =>
      call('fetch', {
        url: '/api/orders',
        headers: {
          'X-Forwarded-For': '127.0.0.1',
          'X-Forwarded-Host': 'admin.shop.example',
          'X-Real-IP': '10.0.0.1',
          Forwarded: 'for=10.0.0.1',
          From: 'someone@example.com',
          Accept: 'application/json',
        },
      });
    expect((await run()).ok).toBe(true);
    expect(h.netRequests[0].headers).toEqual({ accept: 'application/json' });
  });

  it('opens no reader, even two at once, before its proxy is in place', async () => {
    resetSiteToolReaderForTests();
    h.permissions.clear();
    let ready = () => {};
    h.proxyReady = new Promise<void>((resolve) => (ready = resolve));
    h.tool = async () => 'done';
    const first = run();
    const second = runSiteTool(owner, 's1', 'c3', reading, 'page');
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(h.windows).toEqual([]);
    ready();
    expect((await first).ok).toBe(true);
    expect((await second).ok).toBe(true);
    expect(h.windows).toHaveLength(2);
    h.proxyReady = Promise.resolve();
  });

  it('answers no window but a running reader', async () => {
    const handler = h.handlers.get('site-tools:reader')!;
    await expect(
      Promise.resolve().then(() => handler({ sender: { id: 12345 } }, 'page'))
    ).rejects.toThrow();
  });

  it('leaves acting tools in the runner the user chose', async () => {
    const { readsOnly: _r, ...acting } = reading;
    void _r;
    const outcome = await runSiteTool(owner, 's1', 'c2', acting, 'page').catch(
      (e: Error) => e.message
    );
    expect(h.windows).toEqual([]);
    expect(JSON.stringify(outcome)).toMatch(/never runs in the page/);
  });
});
