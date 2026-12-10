import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_MAP_BODY_CHARS } from '../agentMaps';
import { installFakeMapMemory } from './fakeMapMemory';

const SHOP = 'https://shop.example';
const LIBRARY = 'https://library.example';

async function load() {
  vi.resetModules();
  const fake = installFakeMapMemory();
  fake.maps.set(SHOP, {
    version: 1,
    sections: [
      { id: 'home', title: 'The Shop', url: '/', 'x-skink': { source: 'learned', at: 1 } },
      {
        id: 'orders',
        title: 'Your orders',
        url: '/orders',
        'x-skink': { source: 'learned', at: 2, signedIn: true },
      },
    ],
    workflows: [
      {
        id: 'learned-abc',
        title: 'Reach Your orders',
        steps: [{ section: 'home', 'x-skink': { action: { do: 'open', url: '/' } } }],
        'x-skink': { source: 'learned', at: 3, runs: 2, signedIn: true },
      },
      {
        id: 'shared-search',
        title: 'Search the shop',
        steps: [{ section: 'home', 'x-skink': { action: { do: 'open', url: '/' } } }],
        'x-skink': { source: 'community', at: 4 },
      },
    ],
    'x-skink': {
      guide: {
        source: 'learned',
        at: 5,
        text: 'Search is in the header. See {topic:returns}.',
        topics: [{ name: 'returns', title: 'Returns', text: 'Returns go through /orders.' }],
      },
      tools: [
        {
          name: 'find_orders',
          description: 'Lists your orders',
          method: 'GET',
          source: 'learned',
          at: 6,
        },
      ],
    },
  });
  fake.maps.set(LIBRARY, { version: 1, sections: [{ id: 'home', title: 'Library', url: '/' }] });
  const maps = await import('../agentMaps');
  await maps.loadMaps();
  return { maps, fake };
}

const lastSource = (fake: Awaited<ReturnType<typeof load>>['fake']) =>
  fake.memory.putMap.mock.calls.at(-1)?.[3];

describe('the user seeing, editing and removing what the agent keeps about a site', () => {
  beforeEach(() => localStorage.clear());

  it('lists every site with a map and tells subscribers when one changes', async () => {
    const { maps } = await load();
    expect(maps.mapOrigins()).toEqual([LIBRARY, SHOP]);
    const changed = vi.fn();
    const unsubscribe = maps.subscribeToMaps(changed);
    maps.clearMap(LIBRARY);
    expect(changed).toHaveBeenCalled();
    expect(maps.mapOrigins()).toEqual([SHOP]);
    unsubscribe();
  });

  it('keeps the signed-in mark on what was learned on a signed-in page', async () => {
    const { maps } = await load();
    const map = maps.mapFor(SHOP)!;
    expect(map.sections.find((s) => s.id === 'orders')?.['x-skink']?.signedIn).toBe(true);
    expect(map.workflows[0]['x-skink']?.signedIn).toBe(true);
    expect(map.sections[0]['x-skink']?.signedIn).toBeUndefined();
  });

  it('removes one section, workflow, guide topic or the guide, saved as an edit by the user', async () => {
    const { maps, fake } = await load();
    expect(maps.removeMapEntry(SHOP, { kind: 'section', id: 'orders' })).toBe(true);
    expect(lastSource(fake)).toBe('user_edited');
    maps.removeMapEntry(SHOP, { kind: 'workflow', id: 'shared-search' });
    maps.removeMapEntry(SHOP, { kind: 'topic', id: 'returns' });
    let map = maps.mapFor(SHOP)!;
    expect(map.sections.map((s) => s.id)).toEqual(['home']);
    expect(map.workflows.map((w) => w.id)).toEqual(['learned-abc']);
    expect(map['x-skink']?.guide?.topics ?? []).toEqual([]);
    maps.removeMapEntry(SHOP, { kind: 'guide', id: 'guide' });
    map = maps.mapFor(SHOP)!;
    expect(map['x-skink']?.guide).toBeUndefined();
    expect(maps.removeMapEntry(SHOP, { kind: 'section', id: 'nope' })).toBe(false);
  });

  it('edits titles and text through the same leak check as any save, and marks the entry as edited', async () => {
    const { maps, fake } = await load();
    const result = maps.editMapEntry(
      SHOP,
      { kind: 'workflow', id: 'learned-abc' },
      { title: 'Find order 88123 for me@example.com' }
    );
    expect(result.problems).toEqual([]);
    const workflow = maps.mapFor(SHOP)!.workflows.find((w) => w.id === 'learned-abc')!;
    expect(workflow.title).not.toMatch(/88123|me@example\.com/);
    expect(workflow['x-skink']?.edited).toBe(true);
    expect(workflow['x-skink']?.runs).toBe(2);
    expect(lastSource(fake)).toBe('user_edited');

    maps.editMapEntry(
      SHOP,
      { kind: 'section', id: 'home' },
      { title: 'Shop home', summary: 'Start here' }
    );
    expect(maps.mapFor(SHOP)!.sections[0]).toMatchObject({
      title: 'Shop home',
      summary: 'Start here',
    });
    maps.editMapEntry(SHOP, { kind: 'guide', id: 'guide' }, { text: 'Search is at the top.' });
    expect(maps.mapFor(SHOP)!['x-skink']?.guide?.text).toBe('Search is at the top.');
    maps.editMapEntry(SHOP, { kind: 'topic', id: 'returns' }, { text: 'Use the Returns tab.' });
    expect(maps.mapFor(SHOP)!['x-skink']?.guide?.topics?.[0].text).toBe('Use the Returns tab.');
  });

  it('refuses an edit the checks would refuse, and leaves the entry as it was', async () => {
    const { maps } = await load();
    const result = maps.editMapEntry(SHOP, { kind: 'section', id: 'home' }, { title: '' });
    expect(result.problems.length).toBeGreaterThan(0);
    expect(maps.mapFor(SHOP)!.sections[0].title).toBe('The Shop');
  });

  it('removes one of the agent’s site tools from the map and the store', async () => {
    const { maps, fake } = await load();
    expect(await maps.removeSiteTool(SHOP, 'find_orders')).toBe(true);
    expect(maps.siteToolsFor(SHOP)).toEqual([]);
    expect(fake.memory.deleteSiteTool).toHaveBeenCalledWith(SHOP, 'find_orders');
    expect(lastSource(fake)).toBe('user_edited');
  });

  it('lists what an export would hold, flagging signed-in entries, and leaves out what the user removes', async () => {
    const { maps } = await load();
    const review = maps.exportReview(SHOP);
    expect(review.map((e) => [e.kind, e.id, e.signedIn])).toEqual([
      ['section', 'home', false],
      ['section', 'orders', true],
      ['workflow', 'learned-abc', true],
      ['workflow', 'shared-search', false],
      ['guide', 'guide', false],
      ['topic', 'returns', false],
    ]);
    const json = maps.exportMap(SHOP, {
      omit: [
        { kind: 'section', id: 'orders' },
        { kind: 'workflow', id: 'learned-abc' },
      ],
    })!;
    const exported = JSON.parse(json);
    expect(exported.origin).toBe(SHOP);
    expect(exported.sections.map((s: { id: string }) => s.id)).toEqual(['home']);
    expect(exported.workflows.map((w: { id: string }) => w.id)).toEqual(['shared-search']);
    // The agent's own tools never leave this computer in a map.
    expect(exported['x-skink']?.tools).toBeUndefined();
    expect(json).not.toMatch(/runs|signedIn|edited/);
  });

  it('imports a map as a shared one, which the view then shows as shared', async () => {
    const { maps } = await load();
    const json = maps.exportMap(SHOP, { omit: [] })!;
    expect(maps.importMap('https://other.example', json)).toBe(true);
    const imported = maps.mapFor('https://other.example')!;
    expect(imported.sections.every((s) => s['x-skink']?.source === 'community')).toBe(true);
  });
});

describe('marking what was learned while the site looked signed in', () => {
  beforeEach(() => localStorage.clear());

  it('marks the sections, workflows and guide saved then, and keeps the mark on a later visit that looks signed out', async () => {
    const { maps } = await load();
    const site = 'https://mail.example';
    const input = {
      sections: [{ id: 'inbox', title: 'Inbox', url: '/inbox' }],
      workflows: [
        {
          id: 'learned-x',
          title: 'Reach Inbox',
          steps: [{ section: 'inbox', action: { do: 'open', url: '/inbox' } }],
        },
      ],
      guide: 'The inbox lists your mail.',
    };
    maps.saveLearned(site, input, 's1', 'app_learned', { signedIn: true });
    maps.saveLearned(site, input, 's1', 'app_learned');
    const map = maps.mapFor(site)!;
    expect(map.sections[0]['x-skink']?.signedIn).toBe(true);
    expect(map.workflows[0]['x-skink']?.signedIn).toBe(true);
    expect(map['x-skink']?.guide?.signedIn).toBe(true);
    expect(maps.exportReview(site).every((e) => e.signedIn)).toBe(true);
  });
});

describe("the user's edits keep to the limits the agent's own saves keep to", () => {
  beforeEach(() => localStorage.clear());

  it("refuses a topic title or description longer than an agent's save allows", async () => {
    const { maps } = await load();
    const before = JSON.stringify(maps.mapFor(SHOP));
    expect(
      maps.editMapEntry(SHOP, { kind: 'topic', id: 'returns' }, { title: 'x'.repeat(81) }).problems
    ).not.toEqual([]);
    expect(
      maps.editMapEntry(SHOP, { kind: 'topic', id: 'returns' }, { description: 'y'.repeat(201) })
        .problems
    ).not.toEqual([]);
    expect(JSON.stringify(maps.mapFor(SHOP))).toBe(before);
  });

  it('refuses an edit that would make the map bigger than the memory server keeps, instead of showing it saved', async () => {
    const { maps, fake } = await load();
    const body = (topics: Array<{ name: string; text: string }>) => ({
      version: 1,
      sections: [{ id: 'home', title: 'Big', url: '/' }],
      workflows: [],
      'x-skink': { guide: { source: 'learned', at: 1, text: 'Topics.', topics } },
    });
    // Ten topics of 6,000 characters, then one sized so the map sits just
    // under the server's cap.
    const topics = Array.from({ length: 10 }, (_, i) => ({
      name: `t${i}`,
      text: 'a'.repeat(6000),
    }));
    const room =
      MAX_MAP_BODY_CHARS - JSON.stringify(body([...topics, { name: 'last', text: '' }])).length;
    topics.push({ name: 'last', text: 'b'.repeat(room - 500) });
    const big = 'c'.repeat(7000);
    fake.maps.set('https://big.example', body(topics));
    vi.resetModules();
    const fresh = await import('../agentMaps');
    await fresh.loadMaps();
    const before = JSON.stringify(fresh.mapFor('https://big.example'));
    const { problems } = fresh.editMapEntry(
      'https://big.example',
      { kind: 'topic', id: 't0' },
      { text: big }
    );
    expect(problems).not.toEqual([]);
    expect(JSON.stringify(fresh.mapFor('https://big.example'))).toBe(before);
    void maps;
  });

  it("never exports anything the review didn't list, such as a stored site name", async () => {
    const { fake } = await load();
    fake.maps.set('https://named.example', {
      version: 1,
      site: { name: 'Jane Doe’s private shop', description: 'Account 88123' },
      sections: [{ id: 'home', title: 'Home', url: '/', 'x-skink': { source: 'learned', at: 1 } }],
      workflows: [],
    });
    vi.resetModules();
    const fresh = await import('../agentMaps');
    await fresh.loadMaps();
    const out = JSON.parse(fresh.exportMap('https://named.example', { omit: [] })!);
    expect(out).toBeTruthy();
    expect(out.site).toBeUndefined();
  });
});
