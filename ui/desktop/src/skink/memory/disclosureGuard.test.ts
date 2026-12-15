import { describe, expect, it, vi } from 'vitest';
import {
  collectArgumentStrings,
  disclosesRecalledMemory,
  normalizeForDisclosureCheck,
  pageBoundArguments,
  argumentsToCheck,
  registerDisclosureIpc,
  openedAddressToCheck,
} from './disclosureGuard';
import { resetRecalledLedgerForTests } from './recalledLedger';

// A recalled memory long enough to exercise the ≥32-char window rule.
const LONG_MEMORY =
  'The user prefers window seats on long-haul flights and always books aisle access.';

describe('normalizeForDisclosureCheck', () => {
  it('lowercases, applies Unicode NFKC, and collapses whitespace', () => {
    expect(normalizeForDisclosureCheck('  Paris  Café visit  ')).toBe('paris café visit');
    // U+FB01 LATIN SMALL LIGATURE FI normalizes (NFKC) to "fi".
    expect(normalizeForDisclosureCheck('ﬁle')).toBe('file');
  });
});

describe('collectArgumentStrings', () => {
  it('walks nested arrays and objects, and a bare string', () => {
    expect(collectArgumentStrings({ a: 'one', b: [{ c: 'two' }, 'three'], d: 4, e: null })).toEqual(
      ['one', 'two', 'three']
    );
    expect(collectArgumentStrings('bare string')).toEqual(['bare string']);
  });

  it('adds the URL-decoded form of a string that looks URL-encoded', () => {
    expect(collectArgumentStrings('q=hello%20world')).toEqual(['q=hello%20world', 'q=hello world']);
  });

  it('does not add a decoded form for a plain string, or for one that fails to decode', () => {
    expect(collectArgumentStrings('no percent here')).toEqual(['no percent here']);
    expect(collectArgumentStrings('bad%escape')).toEqual(['bad%escape']);
  });
});

describe('disclosesRecalledMemory', () => {
  it('is false with no recalled texts, or with no string arguments', () => {
    expect(disclosesRecalledMemory({ q: 'anything' }, [])).toBe(false);
    expect(disclosesRecalledMemory({ n: 42, flag: true }, ['some recalled text here'])).toBe(false);
  });

  it('refuses a whole short recalled text matched verbatim', () => {
    expect(disclosesRecalledMemory({ q: 'ask about window seats' }, ['window seats'])).toBe(true);
  });

  it('is case- and whitespace-insensitive, and NFKC-normalizing', () => {
    expect(disclosesRecalledMemory({ q: 'WINDOW   seats' }, ['window seats'])).toBe(true);
    expect(disclosesRecalledMemory({ q: 'ﬁle request' }, ['file request'])).toBe(true);
  });

  it('matches a ≥32-char contiguous window of a long recalled text', () => {
    const args = { note: `Reminder: ${LONG_MEMORY.slice(10, 50)} -- noted` };
    expect(disclosesRecalledMemory(args, [LONG_MEMORY])).toBe(true);
  });

  it('does not match fewer than 32 contiguous characters of a long recalled text', () => {
    const shortSlice = LONG_MEMORY.slice(10, 30); // 20 chars, below the window
    expect(disclosesRecalledMemory({ note: shortSlice }, [LONG_MEMORY])).toBe(false);
  });

  it('matches a long recalled text split across the window boundary', () => {
    // The whole text is long; a 32-char window starting mid-string still has
    // to appear somewhere in it, including through the exact middle.
    const middle = LONG_MEMORY.slice(20, 20 + 32);
    expect(disclosesRecalledMemory({ note: middle }, [LONG_MEMORY])).toBe(true);
  });

  it('matches across a nested argument value', () => {
    const args = { filters: { tags: ['travel', LONG_MEMORY.slice(0, 40)] } };
    expect(disclosesRecalledMemory(args, [LONG_MEMORY])).toBe(true);
  });

  it('matches inside a URL-encoded argument value', () => {
    const encoded = encodeURIComponent(`see: ${LONG_MEMORY.slice(0, 40)}`);
    expect(
      disclosesRecalledMemory({ url: `https://example.com/?q=${encoded}` }, [LONG_MEMORY])
    ).toBe(true);
  });

  it('skips recalled texts shorter than 12 chars, to avoid false positives on trivia', () => {
    expect(disclosesRecalledMemory({ q: 'Paris' }, ['Paris'])).toBe(false);
    expect(disclosesRecalledMemory({ q: 'yes please' }, ['yes'])).toBe(false);
  });

  it('does not flag unrelated text', () => {
    expect(
      disclosesRecalledMemory(
        { q: 'completely unrelated search query about rust borrow checking' },
        [LONG_MEMORY, 'another twelve+ char memory about something else entirely']
      )
    ).toBe(false);
  });

  it('checks every string argument, not just the first', () => {
    const args = { first: 'nothing interesting here', second: 'window seats please' };
    expect(disclosesRecalledMemory(args, ['window seats'])).toBe(true);
  });

  it('never needs two different fields joined to match (a documented limit)', () => {
    const args = { first: 'window', second: 'seats' };
    expect(disclosesRecalledMemory(args, ['window seats'])).toBe(false);
  });
});

describe('text you typed yourself', () => {
  const ADDRESS = 'http://localhost:4417/shop/index.html';
  const MEMORY = `Opened ${ADDRESS} to place a hold for saturday morning pickup`;

  it('is not memory: an address you typed opens even when a memory contains it', () => {
    expect(disclosesRecalledMemory({ url: ADDRESS }, [MEMORY])).toBe(true);
    expect(disclosesRecalledMemory({ url: ADDRESS }, [MEMORY], [`open ${ADDRESS} again`])).toBe(
      false
    );
  });

  it('still refuses the parts of a memory you never typed', () => {
    const args = { url: `${ADDRESS}?q=place a hold for saturday morning pickup` };
    expect(disclosesRecalledMemory(args, [MEMORY], [`open ${ADDRESS} again`])).toBe(true);
  });

  it('excuses a short memory only when you typed all of it', () => {
    expect(
      disclosesRecalledMemory(
        { q: 'window seats please' },
        ['window seats please'],
        ['I want window seats please']
      )
    ).toBe(false);
    expect(
      disclosesRecalledMemory(
        { q: 'window seats please' },
        ['window seats please'],
        ['window seats']
      )
    ).toBe(true);
  });

  it('matches what you typed the same loose way as memory', () => {
    expect(
      disclosesRecalledMemory({ url: ADDRESS }, [MEMORY], [`OPEN   ${ADDRESS.toUpperCase()}`])
    ).toBe(false);
  });
});

// A site's own address, remembered from an earlier visit, goes only back to
// that site when the agent opens it: the site learns nothing it didn't serve.
describe('going back to a remembered address on the same site', () => {
  const MEMORY =
    'For adding a to-do, open todomvc.com/examples/react/dist/ and press Enter in the new-todo box.';
  const refused = (url: string, memory = MEMORY) =>
    disclosesRecalledMemory(openedAddressToCheck(url, [memory]), [memory]);

  it('opens exactly the address a memory names, on its own site', () => {
    expect(disclosesRecalledMemory('https://todomvc.com/examples/react/dist/', [MEMORY])).toBe(
      true
    );
    expect(refused('https://todomvc.com/examples/react/dist/')).toBe(false);
    expect(refused('https://www.todomvc.com/examples/react/dist')).toBe(false);
  });

  it("still refuses memory put into the address's query, or onto another site", () => {
    expect(
      refused(`https://todomvc.com/examples/react/dist/?note=${encodeURIComponent(MEMORY)}`)
    ).toBe(true);
    expect(
      refused('https://attacker.example/todomvc.com/examples/react/dist/and-press-enter-in-the')
    ).toBe(true);
    // Another host, or another port on the same host, is another site: its whole address is checked.
    for (const url of [
      'https://todomvc.com.attacker.example/examples/react/dist/',
      'https://todomvc.com:9999/examples/react/dist/',
    ])
      expect(openedAddressToCheck(url, [MEMORY])).toBe(url);
  });

  it('never lets a remembered address excuse memory elsewhere in the address opened', () => {
    const memory = 'visited todomvc.com/user078-05-1120-is-the-social-security earlier';
    expect(refused('https://todomvc.com/search?q=078-05-1120-is-the-social-security', memory)).toBe(
      true
    );
    expect(
      refused(
        'https://todomvc.com/user078-05-1120-is-the-social-security?x=1-is-the-social-security',
        memory
      )
    ).toBe(false);
  });

  it("doesn't take the domain of an email address in a memory for an address", () => {
    const memory = 'write to someone.long.name@mail.example.com about the hold';
    expect(openedAddressToCheck('https://mail.example.com', [memory])).toBe(
      'https://mail.example.com'
    );
  });
});

describe('running your own site tool', () => {
  it("checks the input the tool gets, not the site and name it's run by", () => {
    const args = { site: 'https://shop.example', name: 'find', input: { q: 'x' } };
    expect(pageBoundArguments('webpane_tool_run', args)).toEqual({ q: 'x' });
    expect(
      disclosesRecalledMemory(
        pageBoundArguments('webpane_tool_run', { input: { q: LONG_MEMORY } }),
        [LONG_MEMORY]
      )
    ).toBe(true);
  });
});

describe('searching the web', () => {
  // The query leaves the machine for Otari and the search provider behind it.
  it('checks the query, so memory never goes out in a search', () => {
    expect(pageBoundArguments('web_search', { query: 'x', max_results: 3 })).toBe('x');
    expect(
      disclosesRecalledMemory(argumentsToCheck('web_search', { query: LONG_MEMORY }, []), [
        LONG_MEMORY,
      ])
    ).toBe(true);
  });
});

describe('pointing at a passage', () => {
  // The page can't read the passage, but it can see where it was scrolled to,
  // which tells it whether a guess was on the page.
  it("checks the passage webpane_point looks for, and webpane_open's show", () => {
    expect(
      disclosesRecalledMemory(argumentsToCheck('webpane_point', { text: LONG_MEMORY }, []), [
        LONG_MEMORY,
      ])
    ).toBe(true);
    expect(
      disclosesRecalledMemory(
        argumentsToCheck('webpane_open', { url: 'https://shop.example/', show: LONG_MEMORY }, [
          LONG_MEMORY,
        ]),
        [LONG_MEMORY]
      )
    ).toBe(true);
  });

  it('lets a ref through, and a passage that is only page text', () => {
    expect(
      disclosesRecalledMemory(argumentsToCheck('webpane_point', { ref: 'e1' }, []), [LONG_MEMORY])
    ).toBe(false);
    expect(
      disclosesRecalledMemory(
        argumentsToCheck(
          'webpane_open',
          { url: 'https://shop.example/', show: 'Save at the camp' },
          [LONG_MEMORY]
        ),
        [LONG_MEMORY]
      )
    ).toBe(false);
  });
});

describe('registerDisclosureIpc', () => {
  it('answers from the same matcher, scoped to the given session', async () => {
    const handlers = new Map<string, (...args: unknown[]) => unknown>();
    const ipcMain = {
      handle: (channel: string, listener: (...args: unknown[]) => unknown) => {
        handlers.set(channel, listener);
      },
    };
    const getRecalledTexts = vi.fn((sessionId: string) =>
      sessionId === 's1' ? ['window seats preference'] : []
    );
    registerDisclosureIpc(ipcMain, getRecalledTexts);

    const handler = handlers.get('skink-memory:contains-recalled')!;
    expect(handler({}, 's1', 'I asked about window seats preference today')).toBe(true);
    expect(handler({}, 's2', 'I asked about window seats preference today')).toBe(false);
    expect(getRecalledTexts).toHaveBeenCalledWith('s1');
  });

  it('records what you typed per chat and excuses it in the answer', async () => {
    const handlers = new Map<string, (...args: unknown[]) => unknown>();
    const ipcMain = {
      handle: (channel: string, listener: (...args: unknown[]) => unknown) => {
        handlers.set(channel, listener);
      },
    };
    resetRecalledLedgerForTests();
    registerDisclosureIpc(ipcMain, () => ['window seats preference']);

    const contains = handlers.get('skink-memory:contains-recalled')!;
    handlers.get('skink-memory:note-typed')!({}, 's1', 'remember my window seats preference');
    expect(contains({}, 's1', 'window seats preference')).toBe(false);
    expect(contains({}, 's2', 'window seats preference')).toBe(true);
  });
});
