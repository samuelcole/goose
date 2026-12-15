import { describe, expect, it, vi } from 'vitest';
import type { OtariKeyStore } from '../otari/otariKeys';
import { registerWebSearchIpc, WEB_SEARCH_IPC } from './searchMain';

type Fetch = (url: string, init: NonNullable<Parameters<typeof fetch>[1]>) => Promise<Response>;

function replies(status: number, body: unknown) {
  return vi.fn<Fetch>(
    async () =>
      new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      })
  );
}

function handlerWith(
  keyed: OtariKeyStore['keyed'],
  fetch: Fetch,
  saved = keyed().map((k) => k.api)
) {
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
  const ipcMain = {
    handle: (channel: string, fn: (event: unknown, ...args: unknown[]) => unknown) =>
      handlers.set(channel, fn),
  };
  registerWebSearchIpc(
    ipcMain as never,
    { get: vi.fn(), set: vi.fn(), delete: vi.fn(), keyed, saved: () => saved },
    fetch
  );
  return handlers.get(WEB_SEARCH_IPC)!;
}

const OTARI = { api: 'https://otari.example/api/v1', key: 'k' };
const EMPTY = { object: 'search', results: [] };

describe('the web search IPC', () => {
  it('searches through Otari when Skink is signed in to it, and nowhere else', async () => {
    const fetch = replies(200, EMPTY);
    await handlerWith(() => [OTARI], fetch)({}, { query: 'oscars' });
    expect(fetch.mock.calls.map(([url]) => url)).toEqual(['https://otari.example/api/v1/search']);
  });

  it('searches through Keenable without an Otari sign-in', async () => {
    const fetch = replies(200, EMPTY);
    const outcome = await handlerWith(() => [], fetch)({}, { query: 'oscars' });
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      'https://api.keenable.ai/v1/search/public',
    ]);
    expect(outcome).toMatchObject({ ok: true, response: { search_tool: 'keenable' } });
  });

  it('never sends the query to Keenable when Otari fails', async () => {
    for (const status of [401, 429, 503]) {
      const fetch = replies(status, { detail: 'x' });
      const outcome = await handlerWith(() => [OTARI], fetch)({}, { query: 'oscars' });
      expect(outcome).toMatchObject({ ok: false });
      expect(fetch.mock.calls.map(([url]) => url)).toEqual(['https://otari.example/api/v1/search']);
    }
  });

  it("never sends the query to Keenable when an Otari is saved but its key can't be used", async () => {
    // A provider saved with a pasted key, or a sign-in the keychain can't decrypt right now.
    const fetch = replies(200, EMPTY);
    const outcome = await handlerWith(() => [], fetch, [OTARI.api])({}, { query: 'oscars' });
    expect(fetch).not.toHaveBeenCalled();
    expect(outcome).toMatchObject({ ok: false, reason: 'unavailable' });
  });

  it("refuses a request that isn't a query, without searching", async () => {
    const fetch = replies(200, EMPTY);
    const handle = handlerWith(() => [OTARI], fetch);
    for (const request of [undefined, null, 'oscars', { query: 42 }, { query: '  ' }]) {
      await expect(handle({}, request)).resolves.toMatchObject({ ok: false, reason: 'invalid' });
    }
    expect(fetch).not.toHaveBeenCalled();
  });
});
