import { beforeEach, describe, expect, it } from 'vitest';
import {
  endSearchTrailTurn,
  forgetSearchTrail,
  notePageFailed,
  notePageOpened,
  notePagePointed,
  recordSearch,
  searchTrailFor,
  searchTrailForTurn,
  startSearchTrailTurn,
} from '../searchTrail';
import type { WebSearchResponse } from '../../skink/search/otariSearch';

function response(overrides: Partial<WebSearchResponse> = {}): WebSearchResponse {
  return {
    object: 'search',
    searchId: 's-1',
    search_tool: 'otari',
    results: [
      { rank: 1, title: 'Oscars 2026', url: 'https://oscars.org/2026', snippet: 'Winners...' },
      { rank: 2, title: 'NPR recap', url: 'https://npr.org/2026-winners', snippet: 'A recap...' },
    ],
    ...overrides,
  };
}

beforeEach(() => {
  localStorage.clear();
});

describe('the search trail', () => {
  it('starts empty for a session with no searches', () => {
    expect(searchTrailFor('s1')).toEqual({ searches: [], pages: [] });
  });

  it('records a search by its query and ranked results', () => {
    recordSearch('s1', { query: 'best picture 2026' }, response());
    const trail = searchTrailFor('s1');
    expect(trail.searches).toHaveLength(1);
    expect(trail.searches[0]).toMatchObject({
      searchId: 's-1',
      query: 'best picture 2026',
      searchTool: 'otari',
    });
    expect(trail.searches[0].results).toEqual([
      { rank: 1, title: 'Oscars 2026', url: 'https://oscars.org/2026', snippet: 'Winners...' },
      { rank: 2, title: 'NPR recap', url: 'https://npr.org/2026-winners', snippet: 'A recap...' },
    ]);
  });

  it('never invents a date the provider did not give', () => {
    recordSearch('s1', { query: 'q' }, response());
    expect(searchTrailFor('s1').searches[0].results[0].date).toBeUndefined();
  });

  it('keeps a date the provider gave', () => {
    recordSearch(
      's1',
      { query: 'q' },
      response({
        results: [
          {
            rank: 1,
            title: 'Dated',
            url: 'https://example.com/a',
            snippet: 's',
            date: '2026-03-02',
          },
        ],
      })
    );
    expect(searchTrailFor('s1').searches[0].results[0].date).toBe('2026-03-02');
  });

  it('links an opened page to the search and rank its address came from', () => {
    recordSearch('s1', { query: 'q' }, response());
    notePageOpened('s1', 'https://npr.org/2026-winners');
    expect(searchTrailFor('s1').pages).toEqual([
      { url: 'https://npr.org/2026-winners', searchId: 's-1', rank: 2, status: 'opened' },
    ]);
  });

  it('does not link a page whose address matches no search result', () => {
    recordSearch('s1', { query: 'q' }, response());
    notePageOpened('s1', 'https://example.com/unrelated');
    expect(searchTrailFor('s1').pages).toEqual([]);
  });

  it('links to the most recent search that offered the address', () => {
    recordSearch('s1', { query: 'q1' }, response({ searchId: 's-1' }));
    recordSearch(
      's1',
      { query: 'q2' },
      response({
        searchId: 's-2',
        results: [{ rank: 1, title: 'Oscars 2026', url: 'https://oscars.org/2026', snippet: 'x' }],
      })
    );
    notePageOpened('s1', 'https://oscars.org/2026');
    expect(searchTrailFor('s1').pages).toEqual([
      { url: 'https://oscars.org/2026', searchId: 's-2', rank: 1, status: 'opened' },
    ]);
  });

  it('marks a page cited once it is pointed at, leaving others merely opened', () => {
    recordSearch('s1', { query: 'q' }, response());
    notePageOpened('s1', 'https://oscars.org/2026');
    notePageOpened('s1', 'https://npr.org/2026-winners');
    notePagePointed('s1', 'https://oscars.org/2026');
    const pages = searchTrailFor('s1').pages;
    expect(pages.find((p) => p.url === 'https://oscars.org/2026')?.status).toBe('cited');
    expect(pages.find((p) => p.url === 'https://npr.org/2026-winners')?.status).toBe('opened');
  });

  it('marks cited the entry the agent last opened, when two searches offered the same address', () => {
    recordSearch('s1', { query: 'q1' }, response({ searchId: 's-1' }));
    notePageOpened('s1', 'https://oscars.org/2026');
    recordSearch('s1', { query: 'q2' }, response({ searchId: 's-2' }));
    notePageOpened('s1', 'https://oscars.org/2026');
    notePagePointed('s1', 'https://oscars.org/2026');
    expect(searchTrailFor('s1').pages).toEqual([
      { url: 'https://oscars.org/2026', searchId: 's-1', rank: 1, status: 'opened' },
      { url: 'https://oscars.org/2026', searchId: 's-2', rank: 1, status: 'cited' },
    ]);
  });

  it('links a result that redirected, by the address the search gave, and cites it by where it landed', () => {
    recordSearch('s1', { query: 'q' }, response());
    notePageOpened('s1', 'https://npr.org/2026-winners', 'https://www.npr.org/2026-winners/');
    notePagePointed('s1', 'https://www.npr.org/2026-winners/');
    expect(searchTrailFor('s1').pages).toEqual([
      {
        url: 'https://npr.org/2026-winners',
        landedUrl: 'https://www.npr.org/2026-winners/',
        searchId: 's-1',
        rank: 2,
        status: 'cited',
      },
    ]);
  });

  it('links a page by where it landed when the agent typed the landed address itself', () => {
    recordSearch('s1', { query: 'q' }, response());
    notePageOpened('s1', 'http://oscars.org/2026', 'https://oscars.org/2026');
    expect(searchTrailFor('s1').pages).toEqual([
      { url: 'https://oscars.org/2026', searchId: 's-1', rank: 1, status: 'opened' },
    ]);
  });

  it('pointing at an address never opened from a search does nothing', () => {
    recordSearch('s1', { query: 'q' }, response());
    notePagePointed('s1', 'https://oscars.org/2026');
    expect(searchTrailFor('s1').pages).toEqual([]);
  });

  it('keeps each session separate', () => {
    recordSearch('s1', { query: 'q' }, response());
    expect(searchTrailFor('s2')).toEqual({ searches: [], pages: [] });
  });

  it('forgets a session completely, and leaves others alone', () => {
    recordSearch('s1', { query: 'q' }, response());
    recordSearch('s2', { query: 'q' }, response());
    forgetSearchTrail('s1');
    expect(searchTrailFor('s1')).toEqual({ searches: [], pages: [] });
    expect(searchTrailFor('s2').searches).toHaveLength(1);
  });

  it('forgetting an untracked session is a no-op', () => {
    expect(() => forgetSearchTrail('never-existed')).not.toThrow();
  });

  it('caps how many searches one session keeps, dropping the oldest', () => {
    for (let i = 0; i < 25; i++) {
      recordSearch('s1', { query: `q${i}` }, response({ searchId: `s-${i}` }));
    }
    const searches = searchTrailFor('s1').searches;
    expect(searches.length).toBeLessThanOrEqual(20);
    expect(searches.at(-1)?.searchId).toBe('s-24');
    expect(searches.some((s) => s.searchId === 's-0')).toBe(false);
  });
});

describe('scoping the trail to one turn', () => {
  it('tags a search and the pages opened from it with the active turn', () => {
    startSearchTrailTurn('s1', 'u1');
    recordSearch('s1', { query: 'best picture 2026' }, response());
    notePageOpened('s1', 'https://oscars.org/2026');
    endSearchTrailTurn('s1');

    const turn = searchTrailForTurn('s1', 'u1');
    expect(turn.searches).toHaveLength(1);
    expect(turn.pages).toHaveLength(1);
    expect(searchTrailForTurn('s1', 'u2')).toEqual({ searches: [], pages: [] });
  });

  it('separates two turns in the same chat', () => {
    startSearchTrailTurn('s1', 'u1');
    recordSearch('s1', { query: 'q1' }, response({ searchId: 's-1' }));
    endSearchTrailTurn('s1');

    startSearchTrailTurn('s1', 'u2');
    recordSearch('s1', { query: 'q2' }, response({ searchId: 's-2' }));
    endSearchTrailTurn('s1');

    expect(searchTrailForTurn('s1', 'u1').searches.map((s) => s.searchId)).toEqual(['s-1']);
    expect(searchTrailForTurn('s1', 'u2').searches.map((s) => s.searchId)).toEqual(['s-2']);
  });

  it('tags nothing once the turn has ended', () => {
    startSearchTrailTurn('s1', 'u1');
    endSearchTrailTurn('s1');
    recordSearch('s1', { query: 'q' }, response());
    expect(searchTrailFor('s1').searches[0].turnId).toBeUndefined();
  });

  it('tags nothing when no turn was ever started', () => {
    recordSearch('s1', { query: 'q' }, response());
    expect(searchTrailFor('s1').searches[0].turnId).toBeUndefined();
  });
});

describe('dead ends', () => {
  it('records a blocked page under the search that led to it', () => {
    recordSearch('s1', { query: 'best picture 2026' }, response());
    notePageFailed('s1', 'https://oscars.org/2026', 'https://oscars.org/2026', 'blocked');
    expect(searchTrailFor('s1').pages).toEqual([
      {
        url: 'https://oscars.org/2026',
        searchId: 's-1',
        rank: 1,
        status: 'failed',
        reason: 'blocked',
      },
    ]);
  });

  it('records a page the site answered with an error, with the landed address when it differs', () => {
    recordSearch('s1', { query: 'best picture 2026' }, response());
    notePageFailed('s1', 'https://oscars.org/2026', 'https://oscars.org/2026/gone', 'not found');
    expect(searchTrailFor('s1').pages).toEqual([
      {
        url: 'https://oscars.org/2026',
        landedUrl: 'https://oscars.org/2026/gone',
        searchId: 's-1',
        rank: 1,
        status: 'failed',
        reason: 'not found',
      },
    ]);
  });

  it('never links a failure to an address no search returned', () => {
    recordSearch('s1', { query: 'best picture 2026' }, response());
    notePageFailed(
      's1',
      'https://example.com/unrelated',
      'https://example.com/unrelated',
      'blocked'
    );
    expect(searchTrailFor('s1').pages).toEqual([]);
  });
});

describe('the quoted passage', () => {
  it('keeps the exact text pointed at', () => {
    recordSearch('s1', { query: 'best picture 2026' }, response());
    notePageOpened('s1', 'https://oscars.org/2026');
    notePagePointed('s1', 'https://oscars.org/2026', 'Best Picture goes to...');
    expect(searchTrailFor('s1').pages[0]).toMatchObject({
      status: 'cited',
      quotedText: 'Best Picture goes to...',
    });
  });

  it('keeps no quoted text for a ref-based point', () => {
    recordSearch('s1', { query: 'best picture 2026' }, response());
    notePageOpened('s1', 'https://oscars.org/2026');
    notePagePointed('s1', 'https://oscars.org/2026');
    expect(searchTrailFor('s1').pages[0]).toMatchObject({ status: 'cited' });
    expect('quotedText' in searchTrailFor('s1').pages[0]).toBe(false);
  });
});
