import { describe, expect, it, vi } from 'vitest';
import { KEENABLE_SEARCH_URL, searchWithKeenable } from './keenableSearch';

function keenableReplies(status: number, body: unknown) {
  return vi.fn(
    async (_url: string, _init: NonNullable<Parameters<typeof fetch>[1]>) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      })
  );
}

const BODY = {
  query: 'oscar best picture 2026',
  mode: 'fast',
  results: [
    {
      title: 'Oscars 2026 winners',
      url: 'https://npr.org/2026/03/15/oscars-2026-winners',
      snippet: 'One Battle After Another won Best Picture.',
      published_at: '2026-03-15T23:24:24+00:00',
      acquired_at: '2026-03-16T01:00:00+00:00',
    },
    { title: 'Answer', url: 'https://cards.keenable.ai/c/9', snippet: 'A card.' },
    {
      title: 'Wikipedia',
      url: 'https://en.wikipedia.org/wiki/98th_Academy_Awards',
      snippet: 'x'.repeat(2000),
    },
  ],
};

describe('searching with Keenable', () => {
  it("sends the query to Keenable's free endpoint, naming the app and nothing else", async () => {
    const fetch = keenableReplies(200, BODY);
    await searchWithKeenable({ query: 'oscar best picture 2026', maxResults: 3 }, fetch);
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe(KEENABLE_SEARCH_URL);
    expect(url).toBe('https://api.keenable.ai/v1/search/public');
    expect(init.method).toBe('POST');
    const headers = init.headers as Record<string, string>;
    expect(headers['x-keenable-title']).toBe('Skink');
    expect(Object.keys(headers).map((h) => h.toLowerCase())).not.toContain('authorization');
    expect(JSON.parse(String(init.body))).toEqual({
      query: 'oscar best picture 2026',
      max_results: 3,
    });
  });

  it("returns Otari's shape: ranked, the source's own date, no answer cards, short snippets", async () => {
    const result = await searchWithKeenable({ query: 'q' }, keenableReplies(200, BODY));
    if (!result.ok) throw new Error(result.error);
    expect(result.response.object).toBe('search');
    expect(result.response.search_tool).toBe('keenable');
    expect(result.response.searchId).toMatch(/^s-[0-9a-f]{8}$/);
    expect(result.response.results.map((r) => [r.rank, r.url, r.date])).toEqual([
      [1, 'https://npr.org/2026/03/15/oscars-2026-winners', '2026-03-15T23:24:24+00:00'],
      [2, 'https://en.wikipedia.org/wiki/98th_Academy_Awards', undefined],
    ]);
    expect(result.response.results[1].snippet.length).toBeLessThanOrEqual(601);
  });

  it.each([
    [429, 'busy'],
    [500, 'failed'],
    [503, 'failed'],
  ])("turns Keenable's %i into a plain error, never an empty result", async (status, reason) => {
    const result = await searchWithKeenable(
      { query: 'q' },
      keenableReplies(status, { detail: 'x' })
    );
    expect(result).toEqual({ ok: false, reason, error: expect.any(String) });
  });

  it("says so when Keenable can't be reached", async () => {
    const fetch = vi.fn(async () => {
      throw new TypeError('fetch failed');
    });
    await expect(searchWithKeenable({ query: 'q' }, fetch)).resolves.toMatchObject({
      ok: false,
      reason: 'failed',
    });
  });

  it('refuses an empty query without calling Keenable', async () => {
    const fetch = keenableReplies(200, BODY);
    await expect(searchWithKeenable({ query: ' ' }, fetch)).resolves.toMatchObject({
      ok: false,
      reason: 'invalid',
    });
    expect(fetch).not.toHaveBeenCalled();
  });
});
