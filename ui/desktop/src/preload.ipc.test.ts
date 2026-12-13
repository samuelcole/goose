import { EventEmitter } from 'node:events';
import { beforeEach, expect, it, vi } from 'vitest';

beforeEach(() => {
  vi.resetModules();
});

it('cleans up only its own IPC subscription, including across repeated mounts', async () => {
  const ipcRenderer = new EventEmitter();
  const exposeInMainWorld = vi.fn();
  vi.doMock('electron', () => ({
    default: {},
    contextBridge: { exposeInMainWorld },
    ipcRenderer,
    webUtils: {},
  }));

  await import('./preload');
  const electron = exposeInMainWorld.mock.calls.find(
    ([name]) => name === 'electron'
  )?.[1] as typeof window.electron;

  const callback = vi.fn();
  const channel = 'set-view';
  const unsubscribe = electron.on(channel, callback);
  for (let i = 0; i < 15; i++) {
    const unsubscribeRemount = electron.on(channel, callback);
    expect(ipcRenderer.listenerCount(channel)).toBe(2);
    unsubscribeRemount();
    unsubscribeRemount();
    expect(ipcRenderer.listenerCount(channel)).toBe(1);
  }

  const event = {};
  ipcRenderer.emit(channel, event, 'settings', 'extensions');
  expect(callback).toHaveBeenCalledExactlyOnceWith(event, 'settings', 'extensions');

  unsubscribe();
  expect(ipcRenderer.listenerCount(channel)).toBe(0);
});

it("exposes siteRelay.getToolInfo, bridging it to main's site-relay:tool-info", async () => {
  const ipcRenderer = Object.assign(new EventEmitter(), {
    invoke: vi.fn().mockResolvedValue({ description: 'Searches the shop.' }),
  });
  const exposeInMainWorld = vi.fn();
  vi.doMock('electron', () => ({
    default: {},
    contextBridge: { exposeInMainWorld },
    ipcRenderer,
    webUtils: {},
  }));

  await import('./preload');
  const electron = exposeInMainWorld.mock.calls.find(
    ([name]) => name === 'electron'
  )?.[1] as typeof window.electron;

  const info = await electron.siteRelay.getToolInfo('s1', 'site_shop.example__search');

  expect(ipcRenderer.invoke).toHaveBeenCalledWith(
    'site-relay:tool-info',
    's1',
    'site_shop.example__search'
  );
  expect(info).toEqual({ description: 'Searches the shop.' });
});
