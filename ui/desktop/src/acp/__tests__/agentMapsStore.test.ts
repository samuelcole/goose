import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createUserMessage } from '../../types/message';
import { installFakeMapMemory } from './fakeMapMemory';

async function load() {
  vi.resetModules();
  const maps = await import('../agentMaps');
  const induction = await import('../mapInduction');
  return { maps, induction };
}

const SHOP = 'https://shop.example';
const LEARNED = { version: 1, sections: [{ id: 'events', title: 'Events', url: '/events' }] };

describe('agent maps kept in the memory server', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('loads what the memory server holds and writes each change back as the app learned it', async () => {
    const { maps: server, memory } = installFakeMapMemory();
    server.set('https://library.example', {
      version: 1,
      sections: [{ id: 'catalog', title: 'Catalog', url: '/catalog' }],
      workflows: [],
    });
    const { maps } = await load();
    expect(await maps.learnedMapsOn('s1')).toBe(true);
    expect(maps.mapFor('https://library.example')?.sections[0].title).toBe('Catalog');

    maps.saveLearned(SHOP, LEARNED, 's1');
    await vi.waitFor(() => expect(memory.putMap).toHaveBeenCalled());
    expect(memory.putMap).toHaveBeenCalledWith('s1', SHOP, expect.anything(), 'app_learned');
    expect((server.get(SHOP) as { sections: Array<{ url: string }> }).sections[0].url).toBe(
      '/events'
    );
    expect(localStorage.getItem('goose.agentMaps')).toBeNull();

    maps.saveLearned(SHOP, { sections: [{ id: 'x', title: 'X', url: '/x' }] }, 's1', 'agent_saved');
    await vi.waitFor(() =>
      expect(memory.putMap).toHaveBeenLastCalledWith('s1', SHOP, expect.anything(), 'agent_saved')
    );

    maps.clearMap(SHOP);
    await vi.waitFor(() => expect(memory.deleteMap).toHaveBeenCalledWith(SHOP));
  });

  it('learns nothing and shows no learned map while memory is off, but still shows a site guide', async () => {
    const { memory } = installFakeMapMemory('off');
    const { maps, induction } = await load();
    expect(await maps.learnedMapsOn('s1')).toBe(false);

    induction.startMapTurn('s1', createUserMessage('hi'));
    induction.traceOpen('s1', `${SHOP}/a`, 'A', 200);
    induction.traceOpen('s1', `${SHOP}/b`, 'B', 200);
    expect(await induction.learnMapsAfterTurn('s1')).toEqual([]);
    expect(maps.mapFor(SHOP)).toBeUndefined();
    expect(memory.putMap).not.toHaveBeenCalled();

    maps.setPublisherGuide(SHOP, maps.parseGuide(JSON.stringify(LEARNED), 'publisher', SHOP));
    expect(maps.renderMap(SHOP, false)).toContain('Section events');
  });

  it("doesn't show a map it already loaded in a chat whose memory is off", async () => {
    installFakeMapMemory();
    const { maps } = await load();
    await maps.learnedMapsOn('s1');
    maps.saveLearned(SHOP, LEARNED, 's1');
    expect(maps.renderMap(SHOP, true)).toContain('Section events');
    expect(maps.renderMap(SHOP, false)).toBeUndefined();
    expect(maps.sectionAt(SHOP, '/events', false)).toBeUndefined();
  });

  it("refuses to save until the server's maps have loaded, and loads them once it can", async () => {
    const { memory } = installFakeMapMemory();
    memory.listMaps.mockResolvedValueOnce(null);
    const { maps } = await load();
    expect(await maps.learnedMapsOn('s1')).toBe(false);
    expect(maps.saveLearned(SHOP, LEARNED, 's1').saved).toEqual({
      sections: 0,
      workflows: 0,
      guide: false,
      topics: 0,
    });
    expect(memory.putMap).not.toHaveBeenCalled();

    expect(await maps.learnedMapsOn('s1')).toBe(true);
    expect(maps.saveLearned(SHOP, LEARNED, 's1').saved).toMatchObject({
      sections: 1,
      workflows: 0,
    });
  });

  it('reports whether the store has loaded, and lists sites whose publisher guide was read', async () => {
    installFakeMapMemory();
    const { maps } = await load();
    expect(maps.mapsLoaded()).toBe(false);
    expect(maps.publisherOrigins()).toEqual([]);
    maps.setPublisherText('https://library.example', '# Library\nHow it works.');
    maps.setPublisherGuide(
      SHOP,
      maps.parseGuide(JSON.stringify(LEARNED), 'publisher', SHOP)
    );
    expect(maps.publisherOrigins()).toEqual(['https://library.example', SHOP]);
    await maps.learnedMapsOn('s1');
    expect(maps.mapsLoaded()).toBe(true);
  });

  it('moves maps kept in local storage into the memory server once, then forgets the local copy', async () => {
    const old = {
      version: 1,
      sections: [{ id: 'events', title: 'Events', url: '/events' }],
      workflows: [],
    };
    localStorage.setItem('goose.agentMaps', JSON.stringify({ [SHOP]: old }));
    const { maps: server, memory } = installFakeMapMemory();
    const { maps } = await load();
    await maps.learnedMapsOn('s1');
    expect(memory.putMap).toHaveBeenCalledWith(
      'moved-from-app',
      SHOP,
      expect.anything(),
      'app_learned'
    );
    expect(server.has(SHOP)).toBe(true);
    expect(maps.mapFor(SHOP)?.sections[0].title).toBe('Events');
    expect(localStorage.getItem('goose.agentMaps')).toBeNull();
  });

  it('keeps the local copy when moving it fails, and leaves it alone while memory is off', async () => {
    const old = {
      version: 1,
      sections: [{ id: 'events', title: 'Events', url: '/events' }],
      workflows: [],
    };
    localStorage.setItem('goose.agentMaps', JSON.stringify({ [SHOP]: old }));
    installFakeMapMemory('off');
    let { maps } = await load();
    await maps.learnedMapsOn('s1');
    expect(localStorage.getItem('goose.agentMaps')).not.toBeNull();

    const { memory } = installFakeMapMemory();
    memory.putMap.mockResolvedValue(false);
    ({ maps } = await load());
    await maps.learnedMapsOn('s1');
    expect(localStorage.getItem('goose.agentMaps')).not.toBeNull();
  });
});
