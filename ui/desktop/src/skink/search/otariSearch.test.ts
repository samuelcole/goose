import { describe, expect, it, vi } from 'vitest';
import { MAX_SNIPPET_CHARS, searchWithOtari, type SearchKey } from './otariSearch';

const OTARI: SearchKey = { api: 'https://otari.example/api/v1', key: 'sk-otari-secret' };

function otariReplies(status: number, body: unknown) {
  return vi.fn(
    async (_url: string, _init: NonNullable<Parameters<typeof fetch>[1]>) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      })
  );
}

const TAVILY_BODY = {
  object: 'search',
  search_tool: 'tavily',
  results: [
    {
      title: 'The Oscars 2026',
      url: 'https://www.oscars.org/oscars/ceremonies/2026',
      snippet: 'Winners and nominees.',
      date: null,
      last_updated: null,
    },
    {
      title: 'Answer',
      url: 'https://cards.keenable.ai/c/123',
      snippet: 'A card Keenable wrote itself.',
      date: null,
    },
    {
      title: 'Redirect',
      url: 'https://duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com',
      snippet: 'A redirect, not a destination.',
    },
    { title: 'Not the web', url: 'javascript:alert(1)', snippet: 'x' },
    {
      title: 'Gold Derby',
      url: 'https://www.goldderby.com/article/2026/oscar-predictions/',
      snippet: 'x'.repeat(4096),
      date: '2026-12-01',
    },
  ],
};

describe('searching with Otari', () => {
  it("sends Otari's search request to the saved Otari, with its key, and nowhere else", async () => {
    const fetch = otariReplies(200, TAVILY_BODY);
    await searchWithOtari({ query: 'oscar winners 2026', maxResults: 3 }, [OTARI], fetch);
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe('https://otari.example/api/v1/search');
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>).authorization).toBe('Bearer sk-otari-secret');
    expect(JSON.parse(String(init.body))).toEqual({ query: 'oscar winners 2026', max_results: 3 });
  });

  it("returns Otari's results in rank order, with real addresses only and nothing invented", async () => {
    const result = await searchWithOtari(
      { query: 'oscar winners 2026' },
      [OTARI],
      otariReplies(200, TAVILY_BODY)
    );
    if (!result.ok) throw new Error(result.error);
    expect(result.response.object).toBe('search');
    expect(result.response.search_tool).toBe('tavily');
    expect(result.response.searchId).toMatch(/^s-[0-9a-f]{8}$/);
    expect(result.response.results.map((r) => [r.rank, r.url])).toEqual([
      [1, 'https://www.oscars.org/oscars/ceremonies/2026'],
      [2, 'https://www.goldderby.com/article/2026/oscar-predictions/'],
    ]);
    expect(result.response.results[0]).not.toHaveProperty('date');
    expect(result.response.results[1].date).toBe('2026-12-01');
  });

  it('caps snippets so the results stay small for a local model', async () => {
    const result = await searchWithOtari({ query: 'q' }, [OTARI], otariReplies(200, TAVILY_BODY));
    if (!result.ok) throw new Error(result.error);
    for (const r of result.response.results) {
      expect(r.snippet.length).toBeLessThanOrEqual(MAX_SNIPPET_CHARS + 1);
    }
    expect(result.response.results[1].snippet.endsWith('…')).toBe(true);
  });

  it('asks for 5 results by default and never more than 10', async () => {
    const fetch = otariReplies(200, { object: 'search', results: [] });
    await searchWithOtari({ query: 'q' }, [OTARI], fetch);
    await searchWithOtari({ query: 'q', maxResults: 50 }, [OTARI], fetch);
    expect(JSON.parse(String(fetch.mock.calls[0][1].body)).max_results).toBe(5);
    expect(JSON.parse(String(fetch.mock.calls[1][1].body)).max_results).toBe(10);
  });

  it('never gives the model more results than it asked for', async () => {
    const many = {
      object: 'search',
      results: Array.from({ length: 12 }, (_, i) => ({
        title: `r${i}`,
        url: `https://example.com/${i}`,
        snippet: 's',
      })),
    };
    const two = await searchWithOtari(
      { query: 'q', maxResults: 2 },
      [OTARI],
      otariReplies(200, many)
    );
    const ten = await searchWithOtari(
      { query: 'q', maxResults: 50 },
      [OTARI],
      otariReplies(200, many)
    );
    if (!two.ok || !ten.ok) throw new Error('search failed');
    expect(two.response.results.map((r) => r.url)).toEqual([
      'https://example.com/0',
      'https://example.com/1',
    ]);
    expect(ten.response.results).toHaveLength(10);
  });

  it('uses the first Otari it is given, the one signed in to most recently', async () => {
    const fetch = otariReplies(200, { object: 'search', results: [] });
    await searchWithOtari(
      { query: 'q' },
      [OTARI, { api: 'https://old.example/api/v1', key: 'old' }],
      fetch
    );
    expect(fetch.mock.calls[0][0]).toBe('https://otari.example/api/v1/search');
  });

  it("says search isn't available, and calls nothing, without a kept Otari sign-in", async () => {
    const fetch = otariReplies(200, TAVILY_BODY);
    const result = await searchWithOtari({ query: 'q' }, [], fetch);
    expect(result).toEqual({ ok: false, reason: 'unavailable', error: expect.any(String) });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('refuses an empty query without calling Otari', async () => {
    const fetch = otariReplies(200, TAVILY_BODY);
    const result = await searchWithOtari({ query: '   ' }, [OTARI], fetch);
    expect(result.ok).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    [401, 'refused'],
    [403, 'refused'],
    [402, 'refused'],
    [429, 'busy'],
    [503, 'failed'],
  ])("turns Otari's %i into a plain error, never an empty result", async (status, reason) => {
    const result = await searchWithOtari(
      { query: 'q' },
      [OTARI],
      otariReplies(status, { detail: 'x' })
    );
    expect(result).toEqual({ ok: false, reason, error: expect.any(String) });
  });

  it("says so when Otari can't be reached", async () => {
    const fetch = vi.fn(async () => {
      throw new TypeError('fetch failed');
    });
    const result = await searchWithOtari({ query: 'q' }, [OTARI], fetch);
    expect(result).toEqual({ ok: false, reason: 'failed', error: expect.any(String) });
  });

  it('never puts the key in an error the model sees', async () => {
    for (const status of [401, 429, 500]) {
      const result = await searchWithOtari(
        { query: 'q' },
        [OTARI],
        otariReplies(status, { detail: OTARI.key })
      );
      expect(JSON.stringify(result)).not.toContain(OTARI.key);
    }
  });
});

describe("Otari's result dates", () => {
  it("takes a date only from Otari's own date field", async () => {
    const fetch = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            object: 'search',
            results: [
              {
                title: 'T',
                url: 'https://example.com/a',
                snippet: 's',
                published_at: '1999-01-01',
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
    );
    const outcome = await searchWithOtari(
      { query: 'q' },
      [{ api: 'https://o.example/api/v1', key: 'k' }],
      fetch
    );
    if (!outcome.ok) throw new Error(outcome.error);
    expect(outcome.response.results[0]).not.toHaveProperty('date');
  });
});
