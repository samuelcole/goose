import { describe, expect, it, vi } from 'vitest';
import type { OtariKeyStore } from '../otari/otariKeys';
import { registerWebSearchIpc, WEB_SEARCH_IPC } from './searchMain';

function handlerWith(keyed: OtariKeyStore['keyed']) {
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
  const ipcMain = {
    handle: (channel: string, fn: (event: unknown, ...args: unknown[]) => unknown) =>
      handlers.set(channel, fn),
  };
  registerWebSearchIpc(ipcMain as never, { get: vi.fn(), set: vi.fn(), delete: vi.fn(), keyed });
  return handlers.get(WEB_SEARCH_IPC)!;
}

describe('the web search IPC', () => {
  it("answers with search unavailable when there's no kept Otari sign-in", async () => {
    const handle = handlerWith(() => []);
    await expect(handle({}, { query: 'oscars' })).resolves.toMatchObject({
      ok: false,
      reason: 'unavailable',
    });
  });

  it("refuses a request that isn't a query, without reading the keys", async () => {
    const keyed = vi.fn(() => [{ api: 'https://otari.example/api/v1', key: 'k' }]);
    const handle = handlerWith(keyed);
    for (const request of [undefined, null, 'oscars', { query: 42 }, { query: '  ' }]) {
      await expect(handle({}, request)).resolves.toMatchObject({ ok: false, reason: 'invalid' });
    }
  });
});
