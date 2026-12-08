import { describe, expect, it, vi, beforeEach } from 'vitest';
import {
  isWebLink,
  openWebLink,
  registerDefaultBrowserIpc,
  takePendingWebLinks,
  type WebLinkWindow,
} from './webLinksMain';

function fakeWindow(id: number, minimized = false) {
  const sent: Array<[string, ...unknown[]]> = [];
  const win = {
    id,
    isMinimized: vi.fn(() => minimized),
    restore: vi.fn(),
    focus: vi.fn(),
    webContents: { send: (channel: string, ...args: unknown[]) => sent.push([channel, ...args]) },
  } satisfies WebLinkWindow;
  return { win, sent };
}

describe('isWebLink', () => {
  it('accepts http and https, and nothing else', () => {
    expect(isWebLink('https://example.com/a?b=c')).toBe(true);
    expect(isWebLink('http://localhost:3000/')).toBe(true);
    expect(isWebLink('goose://extension?cmd=x')).toBe(false);
    expect(isWebLink('file:///etc/passwd')).toBe(false);
    expect(isWebLink('javascript:alert(1)')).toBe(false);
    expect(isWebLink('not a url')).toBe(false);
  });
});

describe('openWebLink', () => {
  beforeEach(() => {
    for (const id of [1, 2, 3]) takePendingWebLinks(id);
  });

  it('sends the link to a ready window, which starts a new chat with it', async () => {
    const { win, sent } = fakeWindow(1);
    const createWindow = vi.fn();
    await openWebLink('https://example.com/', {
      target: () => win,
      createWindow,
      isReady: () => true,
    });
    expect(sent).toEqual([['open-web-link', 'https://example.com/']]);
    expect(win.focus).toHaveBeenCalled();
    expect(createWindow).not.toHaveBeenCalled();
  });

  it('restores a minimized window', async () => {
    const { win } = fakeWindow(1, true);
    await openWebLink('https://example.com/', {
      target: () => win,
      createWindow: vi.fn(),
      isReady: () => true,
    });
    expect(win.restore).toHaveBeenCalled();
  });

  it('holds the link for a window that is still starting, and hands it over once', async () => {
    const { win, sent } = fakeWindow(2);
    await openWebLink('https://example.com/one', {
      target: () => win,
      createWindow: vi.fn(),
      isReady: () => false,
    });
    expect(sent).toEqual([]);
    expect(takePendingWebLinks(2)).toEqual(['https://example.com/one']);
    expect(takePendingWebLinks(2)).toEqual([]);
  });

  it('opens a window when there is none, and holds the link for it', async () => {
    const { win } = fakeWindow(3);
    const createWindow = vi.fn().mockResolvedValue(win);
    await openWebLink('https://example.com/cold', {
      target: () => undefined,
      createWindow,
      isReady: () => false,
    });
    expect(createWindow).toHaveBeenCalledTimes(1);
    expect(takePendingWebLinks(3)).toEqual(['https://example.com/cold']);
  });

  it('opens one window for links that arrive together while none is open', async () => {
    const { win } = fakeWindow(3);
    let resolveWindow: (w: WebLinkWindow) => void = () => {};
    const createWindow = vi.fn(
      () => new Promise<WebLinkWindow>((resolve) => (resolveWindow = resolve))
    );
    const deps = { target: () => undefined, createWindow, isReady: () => false };

    const first = openWebLink('https://example.com/a', deps);
    const second = openWebLink('https://example.com/b', deps);
    resolveWindow(win);
    await Promise.all([first, second]);

    expect(createWindow).toHaveBeenCalledTimes(1);
    expect(takePendingWebLinks(3)).toEqual(['https://example.com/a', 'https://example.com/b']);
  });

  it('ignores anything that is not a web link', async () => {
    const { win, sent } = fakeWindow(1);
    const createWindow = vi.fn();
    await openWebLink('file:///etc/passwd', {
      target: () => win,
      createWindow,
      isReady: () => true,
    });
    expect(sent).toEqual([]);
    expect(createWindow).not.toHaveBeenCalled();
  });
});

describe('registerDefaultBrowserIpc', () => {
  function setUp(isPackaged: boolean, defaults: string[] = []) {
    const handlers = new Map<string, (...args: unknown[]) => unknown>();
    const app = {
      isPackaged,
      isDefaultProtocolClient: vi.fn((scheme: string) => defaults.includes(scheme)),
      setAsDefaultProtocolClient: vi.fn((scheme: string) => {
        defaults.push(scheme);
        return true;
      }),
    };
    registerDefaultBrowserIpc({ handle: (channel, fn) => handlers.set(channel, fn) }, app);
    return { handlers, app };
  }

  it('is the default only when it handles both http and https', async () => {
    expect(await setUp(true, ['http', 'https']).handlers.get('default-browser:get')!()).toEqual({
      isDefault: true,
      canBeDefault: true,
    });
    expect(await setUp(true, ['https']).handlers.get('default-browser:get')!()).toEqual({
      isDefault: false,
      canBeDefault: true,
    });
  });

  it('asks the system to make the installed app handle http and https', async () => {
    const { handlers, app } = setUp(true);
    await handlers.get('default-browser:set')!();
    expect(app.setAsDefaultProtocolClient.mock.calls.map(([scheme]) => scheme)).toEqual([
      'http',
      'https',
    ]);
  });

  it('never registers a development build as the browser', async () => {
    const { handlers, app } = setUp(false);
    expect(await handlers.get('default-browser:get')!()).toEqual({
      isDefault: false,
      canBeDefault: false,
    });
    await handlers.get('default-browser:set')!();
    expect(app.setAsDefaultProtocolClient).not.toHaveBeenCalled();
  });
});
