import { beforeEach, describe, expect, it, vi } from 'vitest';
import { performance } from 'node:perf_hooks';
import type { AgentMap } from '../agentMaps';
import { generalizeMap, NO_TERMS } from '../mapPrivacy';
import { installFakeMapMemory } from './fakeMapMemory';

async function load() {
  vi.resetModules();
  const maps = await import('../agentMaps');
  await maps.loadMaps();
  return maps;
}

const SHOP = 'https://shop.example';

describe('what a learned map keeps about the user', () => {
  beforeEach(() => {
    localStorage.clear();
    installFakeMapMemory();
  });

  it('turns account numbers, emails and long ids in a path into placeholders', async () => {
    const maps = await load();
    const result = maps.saveLearned(SHOP, {
      sections: [
        { id: 'order', title: 'Order 88123', url: '/account/orders/88123' },
        { id: 'profile', title: 'Profile', url: '/u/jane@example.com/profile' },
        { id: 'cart', title: 'Cart', url: '/cart/3f2a9c1e-7b4d-4e2a-9c1e-7b4d4e2a9c1e' },
      ],
    });
    const sections = maps.mapFor(SHOP)!.sections;
    const byId = (id: string) => sections.find((s) => s.id === id)!;
    expect(byId('order')).toMatchObject({
      urlPattern: '/account/orders/{id}',
      title: 'Order {id}',
    });
    expect(byId('order').url).toBeUndefined();
    expect(byId('profile').urlPattern).toBe('/u/{id}/profile');
    expect(byId('cart').urlPattern).toBe('/cart/{id}');
    expect(JSON.stringify(maps.mapFor(SHOP))).not.toMatch(/88123|jane@example|3f2a9c1e/);
    expect(result.generalized).toBeGreaterThanOrEqual(3);
  });

  it('turns account numbers in names and titles into placeholders, even when no path held them', async () => {
    const maps = await load();
    maps.saveLearned(SHOP, {
      workflows: [
        {
          id: 'order',
          title: 'Track parcel 1Z999AA10123456784',
          steps: [
            { action: { do: 'open', url: '/account/orders' } },
            { action: { do: 'click', role: 'link', name: 'Order #88123' } },
          ],
        },
      ],
    });
    const text = JSON.stringify(maps.mapFor(SHOP));
    expect(text).not.toMatch(/88123|1Z999/);
    expect(maps.mapFor(SHOP)!.workflows[0].steps[1]['x-skink']?.action).toMatchObject({
      name: 'Order #{id}',
    });
  });

  it('turns what the user said or typed into a placeholder wherever it lands', async () => {
    const maps = await load();
    maps.notePersonalText('s1', 'Is Piranesi in stock at the shop?', 'said');
    maps.notePersonalText('s1', 'Susanna Clarke', 'typed');
    maps.saveLearned(
      SHOP,
      {
        sections: [
          { id: 'results', title: 'Results for piranesi', url: '/search/site/piranesi' },
          { id: 'shop', title: 'Shop', url: '/shop' },
        ],
        workflows: [
          {
            id: 'find',
            title: 'Find a book',
            steps: [
              { action: { do: 'open', url: '/search/site/piranesi' } },
              { action: { do: 'click', role: 'link', name: 'Piranesi by Susanna Clarke' } },
            ],
          },
        ],
      },
      's1'
    );
    const map = maps.mapFor(SHOP)!;
    expect(map.sections[0]).toMatchObject({
      urlPattern: '/search/site/{value}',
      title: 'Results for {value}',
    });
    expect(map.sections[1]).toMatchObject({ url: '/shop', title: 'Shop' });
    const steps = map.workflows[0].steps.map((s) => s['x-skink']?.action);
    expect(steps[0]).toMatchObject({ url: '/search/site/{value}' });
    expect(steps[1]).toMatchObject({ name: '{value} by {value}' });
    expect(JSON.stringify(map).toLowerCase()).not.toMatch(/piranesi|susanna/);
  });

  it("keeps a site's own top-level sections even when the user said the same word", async () => {
    const maps = await load();
    maps.notePersonalText('s1', 'What events are coming up?', 'said');
    maps.saveLearned(SHOP, { sections: [{ id: 'events', title: 'Events', url: '/events' }] }, 's1');
    expect(maps.mapFor(SHOP)!.sections[0]).toMatchObject({ url: '/events', title: 'Events' });
  });

  it("doesn't carry one chat's words into another chat's save", async () => {
    const maps = await load();
    maps.notePersonalText('s1', 'piranesi', 'said');
    maps.saveLearned(
      SHOP,
      { sections: [{ id: 'r', title: 'R', url: '/search/site/piranesi' }] },
      's2'
    );
    expect(maps.mapFor(SHOP)!.sections[0].url).toBe('/search/site/piranesi');
  });

  it('checks an imported map the same way', async () => {
    const maps = await load();
    expect(
      maps.importMap(
        SHOP,
        JSON.stringify({
          version: 1,
          sections: [{ id: 'o', title: 'Order 55512', url: '/account/orders/55512' }],
        })
      )
    ).toBe(true);
    expect(maps.mapFor(SHOP)!.sections[0]).toMatchObject({ urlPattern: '/account/orders/{id}' });
  });

  it('places a page in a section whose path has a placeholder', async () => {
    const maps = await load();
    maps.saveLearned(SHOP, {
      sections: [{ id: 'order', title: 'Order', url: '/account/orders/88123' }],
    });
    expect(maps.sectionAt(SHOP, '/account/orders/99999', true)?.id).toBe('order');
    expect(maps.sectionAt(SHOP, '/account/orders/99999/items', true)).toBeUndefined();
  });

  it("checks a guide's text the same way, and keeps only placeholders in its addresses' queries", async () => {
    const maps = await load();
    maps.notePersonalText('s1', 'Susanna Clarke', 'typed');
    maps.notePersonalText('s1', 'Is Piranesi in stock?', 'said');
    maps.saveLearned(
      SHOP,
      {
        guide: [
          'Results are at /search/site/piranesi, and events at /events.',
          'Orders: /account/orders/88123 or https://shop.example/track?n=Z99&email=jane@example.com#top',
          'Search with /search?q={term}&page=2.',
          'Status at shop.example/status?token=abcxyz or track.example.co.uk/t/piranesi.',
          'Your saved author is Susanna Clarke.',
        ].join('\n'),
      },
      's1'
    );
    const text = maps.mapFor(SHOP)!['x-skink']!.guide!.text;
    expect(text).not.toMatch(/88123|Z99|jane@example|#top|Susanna|piranesi|abcxyz/i);
    expect(text).toMatch(/shop\.example\/status\?token=\{value\}/);
    expect(text).toMatch(/\/search\/site\/\{value\}, and events at \/events\./);
    expect(text).toMatch(/\/search\?q=\{term\}&page=\{value\}/);
    expect(text).toMatch(/https:\/\/shop\.example\/track\?n=\{value\}&email=\{value\}/);
  });
});

describe('generalizing a guide', () => {
  // Timing a quarter-size input just before the full one, rather than checking a fixed cap,
  // keeps these checks steady on a busy machine, which slows both runs alike. Linear work
  // grows about 4 times; the quadratic work these guard against grows about 16 times.
  const LINEAR_GROWTH_LIMIT = 8;
  const fastestOf = (runs: number, build: () => AgentMap): number => {
    let fastest = Infinity;
    for (let run = 0; run < runs; run++) {
      const map = build();
      const started = performance.now();
      generalizeMap(map, NO_TERMS);
      fastest = Math.min(fastest, performance.now() - started);
    }
    return fastest;
  };
  const growthWhenFourTimesBigger = (build: (size: number) => AgentMap): number => {
    const small = fastestOf(5, () => build(1));
    return fastestOf(5, () => build(4)) / small;
  };

  const mapWithGuide = (text: string): AgentMap => ({
    version: 1,
    sections: [],
    workflows: [],
    'x-skink': {
      guide: {
        text: 'Index.',
        topics: [{ name: 't', title: 'A topic', description: 'What it covers.', text }],
        source: 'learned',
        at: 0,
      },
    },
  });

  // Each check used to rescan the rest of an unbroken run from every character in it, so a
  // long token (a pasted blob, minified text) stalled the app for seconds on save.
  it('takes time in proportion to the text, even in one long run without spaces', () => {
    expect(
      growthWhenFourTimesBigger((size) => mapWithGuide('x'.repeat(20_000 * size)))
    ).toBeLessThan(LINEAR_GROWTH_LIMIT);
  });

  it('still finds emails and ids inside punctuation', () => {
    const map = mapWithGuide(
      'Mail me:bob@shop.example, or a.b.c@x.org; order ABC12345xyz and 9999 items; keep x@y and plain words.'
    );
    generalizeMap(map, NO_TERMS);
    expect(map['x-skink']!.guide!.topics![0].text).toBe(
      'Mail {email}, or {email}; order {id} and {id} items; keep x@y and plain words.'
    );
  });

  it('finds an email that starts right where another ends', () => {
    const map = mapWithGuide(
      'Contact bob@shop.example4000@foo.com or mailto:bob@shop.example4000support@help.example for help'
    );
    generalizeMap(map, NO_TERMS);
    expect(map['x-skink']!.guide!.topics![0].text).toBe(
      'Contact {email}{email} or {email}{email} for help'
    );
  });

  const idLike = (i: number) => `abcdefghijklmnopqrst${String(i).padStart(4, '0')}`;
  const urlOfIds = (first: number) =>
    '/' + Array.from({ length: 15 }, (_, i) => idLike(first + i)).join('/');

  // Each id found in an address used to get its own pattern, run over every
  // name and note in the map: thousands of ids times hundreds of fields.
  it('takes time in proportion to the map, even with many ids in its addresses', () => {
    const mapWithIds = (size: number): AgentMap => ({
      version: 1,
      sections: Array.from({ length: 10 * size }, (_, i) => ({
        id: `s${i}`,
        title: 'Section title words',
        url: urlOfIds(i * 15),
        summary: 'A summary in words',
      })),
      workflows: Array.from({ length: 5 * size }, (_, w) => ({
        id: `w${w}`,
        title: 'Workflow title words',
        steps: Array.from({ length: 15 }, (_, s) => ({
          hint: 'A hint in words',
          'x-skink': {
            action: { do: 'open' as const, url: urlOfIds(150 * size + (w * 15 + s) * 15) },
            expect: 'What should happen',
          },
        })),
      })),
    });
    expect(growthWhenFourTimesBigger(mapWithIds)).toBeLessThan(LINEAR_GROWTH_LIMIT);
  });

  it('replaces the whole of an id that contains another, leaving no part of it', () => {
    const map: AgentMap = {
      version: 1,
      sections: [
        { id: 'a', title: 'A', url: '/orders/abcdefghijklmnopqrst1' },
        { id: 'b', title: 'Order abcdefghijklmnopqrst12', url: '/orders/abcdefghijklmnopqrst12' },
      ],
      workflows: [],
    };
    generalizeMap(map, NO_TERMS);
    expect(map.sections[1].title).toBe('Order {id}');
  });
});
