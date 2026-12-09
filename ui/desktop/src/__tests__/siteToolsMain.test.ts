import { beforeEach, describe, expect, it, vi } from 'vitest';

// siteToolsMain.ts drives Electron directly, so the parts it uses are faked.
// A page "runs" a tool by calling back into the test, which stands in for the
// tool's code; the pane session's request listeners are captured so the test
// can report requests as the browser would.
const { listeners, windows, pane } = vi.hoisted(() => {
  type Details = {
    url: string;
    method: string;
    webContentsId?: number;
    statusCode?: number;
    error?: string;
    resourceType?: string;
    frame?: { parent: unknown } | null;
  };
  const listeners: { completed?: (d: Details) => void; error?: (d: Details) => void } = {};
  const windows: Array<{ partition: string; loaded?: string; destroyed: boolean }> = [];
  const pane = {
    url: 'https://www.shop.example/orders',
    page: { id: 77, isDestroyed: () => false, reload: () => {} } as Record<string, unknown>,
  };
  return { listeners, windows, pane };
});

let nextRun: (contents: { id: number }) => Promise<unknown> = async () => ({ ok: true });

vi.mock('electron', () => {
  class BrowserWindow {
    record: { partition: string; loaded?: string; destroyed: boolean };
    webContents: Record<string, unknown>;
    constructor(options: { webPreferences: { partition: string } }) {
      this.record = { partition: options.webPreferences.partition, destroyed: false };
      windows.push(this.record);
      const contents: Record<string, unknown> = { id: 500 + windows.length };
      Object.assign(contents, {
        setWindowOpenHandler: () => {},
        loadURL: async (url: string) => {
          this.record.loaded = url;
        },
        executeJavaScriptInIsolatedWorld: async () => nextRun(contents as { id: number }),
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
  return {
    BrowserWindow,
    ipcMain: { handle: vi.fn() },
    session: {
      fromPartition: () => ({
        webRequest: {
          onCompleted: (fn: never) => (listeners.completed = fn),
          onErrorOccurred: (fn: never) => (listeners.error = fn),
        },
      }),
    },
  };
});

vi.mock('../webPaneMain', () => ({
  WEB_PANE_PARTITION: 'persist:goose-web',
  panePageUrl: () => pane.url,
  withPanePage: async (_owner: unknown, _sessionId: string, run: (page: unknown) => unknown) =>
    run(pane.page),
}));

const { runSiteTool } = await import('../siteToolsMain');

const send = vi.fn();
const owner = { isDestroyed: () => false, send } as never;
const SHOP = 'https://www.shop.example';
const request = { origin: SHOP, code: 'return 1;', input: {} };

describe('running a site tool', () => {
  beforeEach(() => {
    pane.url = `${SHOP}/orders`;
    windows.length = 0;
    send.mockClear();
    (pane.page as { executeJavaScriptInIsolatedWorld?: unknown }).executeJavaScriptInIsolatedWorld =
      async () => nextRun(pane.page as { id: number });
  });

  it("runs in a hidden copy of the pane's page, in the pane's own session, and closes it after", async () => {
    nextRun = async () => ({ ok: true, value: '"done"' });
    const outcome = await runSiteTool(owner, 's1', 'c1', request, 'sandbox');
    expect(outcome).toMatchObject({ ok: true, value: '"done"', runner: 'sandbox' });
    expect(windows).toEqual([
      { partition: 'persist:goose-web', loaded: `${SHOP}/orders`, destroyed: true },
    ]);
  });

  it('records and shows every request made while the tool runs, to any site, and none after', async () => {
    nextRun = async (contents) => {
      listeners.completed!({
        url: 'https://api.shop.example/v1',
        method: 'GET',
        webContentsId: contents.id,
        statusCode: 200,
      });
      listeners.error!({
        url: 'https://other.example/x',
        method: 'POST',
        webContentsId: contents.id,
        error: 'net::ERR_FAILED',
      });
      listeners.completed!({
        url: 'https://unrelated.example/',
        method: 'GET',
        webContentsId: 12,
        statusCode: 200,
      });
      return { ok: true, value: '1' };
    };
    const outcome = await runSiteTool(owner, 's1', 'c2', request, 'page');
    expect(outcome.requests).toEqual([
      { method: 'GET', url: 'https://api.shop.example/v1', status: 200 },
      { method: 'POST', url: 'https://other.example/x', failed: 'net::ERR_FAILED' },
    ]);
    expect(send).toHaveBeenCalledWith('site-tools:request', 's1', 'c2', outcome.requests[0]);
    expect(windows).toEqual([]);
    send.mockClear();
    listeners.completed!({
      url: 'https://api.shop.example/late',
      method: 'GET',
      webContentsId: 77,
      statusCode: 200,
    });
    expect(send).not.toHaveBeenCalled();
  });

  it("records what a tool's script can send, not the page's own images, styles and scripts", async () => {
    nextRun = async (contents) => {
      for (const [resourceType, url] of [
        ['image', 'https://www.shop.example/cover.jpg'],
        ['stylesheet', 'https://www.shop.example/site.css'],
        ['script', 'https://www.shop.example/app.js'],
        ['xhr', 'https://www.shop.example/api/search?q=whales'],
      ]) {
        listeners.completed!({
          url,
          method: 'GET',
          webContentsId: contents.id,
          statusCode: 200,
          resourceType,
        });
      }
      return { ok: true, value: '1' };
    };
    const outcome = await runSiteTool(owner, 's1', 'c5', request, 'sandbox');
    expect(outcome.requests.map((r) => r.url)).toEqual([
      'https://www.shop.example/api/search?q=whales',
    ]);
  });

  it("leaves out what the page's iframes load and send while a tool runs, such as its ads", async () => {
    const subframe = { parent: {} };
    nextRun = async (contents) => {
      for (const [resourceType, url, frame] of [
        ['subFrame', 'https://ads.example/safeframe/container.html', subframe],
        ['xhr', 'https://bids.example/header/auction', subframe],
        ['xhr', 'https://www.shop.example/api/search?q=whales', { parent: null }],
      ] as const) {
        listeners.completed!({
          url,
          method: 'POST',
          webContentsId: contents.id,
          statusCode: 200,
          resourceType,
          frame,
        });
      }
      return { ok: true, value: '1' };
    };
    const outcome = await runSiteTool(owner, 's1', 'c6', request, 'page');
    expect(outcome.requests.map((r) => r.url)).toEqual([
      'https://www.shop.example/api/search?q=whales',
    ]);
  });

  it('runs two calls on the same page one after the other, so each records only its own requests', async () => {
    let releaseFirst: () => void = () => {};
    const report = (url: string) =>
      listeners.completed!({ url, method: 'GET', webContentsId: 77, statusCode: 200 });
    nextRun = async () => {
      report('https://www.shop.example/first-a');
      await new Promise<void>((resolve) => (releaseFirst = resolve));
      report('https://www.shop.example/first-b');
      return { ok: true, value: '"first"' };
    };
    const first = runSiteTool(owner, 's1', 'one', request, 'page');
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    nextRun = async () => {
      report('https://www.shop.example/second');
      return { ok: true, value: '"second"' };
    };
    const second = runSiteTool(owner, 's1', 'two', request, 'page');
    await new Promise((resolve) => setTimeout(resolve, 20));
    releaseFirst();
    const [a, b] = await Promise.all([first, second]);
    expect(a.requests.map((r) => r.url)).toEqual([
      'https://www.shop.example/first-a',
      'https://www.shop.example/first-b',
    ]);
    expect(b.requests.map((r) => r.url)).toEqual(['https://www.shop.example/second']);
  });

  it('rejects a malformed call', async () => {
    expect(
      (await runSiteTool(owner, 's1', 'x', { origin: SHOP, code: 1, input: {} }, 'page')).error
    ).toMatch(/Not a site tool call/);
    expect(
      (await runSiteTool(owner, 's1', 'x', { origin: SHOP, code: '', input: [] }, 'page')).error
    ).toMatch(/Not a site tool call/);
  });

  it("refuses to run for a site the pane isn't showing", async () => {
    pane.url = 'https://elsewhere.example/';
    const outcome = await runSiteTool(owner, 's1', 'c3', request, 'sandbox');
    expect(outcome.ok).toBe(false);
    expect(outcome.error).toMatch(/isn't showing/);
    expect(windows).toEqual([]);
  });

  it("reports the tool's own error", async () => {
    nextRun = async () => ({ ok: false, error: 'no orders page' });
    expect(await runSiteTool(owner, 's1', 'c4', request, 'page')).toMatchObject({
      ok: false,
      error: 'no orders page',
    });
  });

  it('hands back a long result whole, and refuses one over 1 MB rather than cutting it', async () => {
    const long = JSON.stringify({ items: 'x'.repeat(200_000) });
    nextRun = async () => ({ ok: true, value: long });
    const whole = await runSiteTool(owner, 's1', 'c5', request, 'page');
    expect(whole).toMatchObject({ ok: true, value: long });
    nextRun = async () => ({ ok: true, value: JSON.stringify('y'.repeat(1_100_000)) });
    const over = await runSiteTool(owner, 's1', 'c6', request, 'page');
    expect(over.ok).toBe(false);
    expect(over.error).toMatch(/over 1 MB/);
    expect(over.value).toBeUndefined();
  });
});
