import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createUserMessage } from '../../types/message';
import { installFakeMapMemory } from './fakeMapMemory';

async function load() {
  vi.resetModules();
  const maps = await import('../agentMaps');
  const induction = await import('../mapInduction');
  await maps.loadMaps();
  return { maps, induction };
}

const SHOP = 'https://shop.example';

const containsRecalled = vi.fn(async (_sessionId: string, _text: string) => false);

describe('learning a map from what ran in a turn', () => {
  beforeEach(() => {
    localStorage.clear();
    installFakeMapMemory().memory.containsRecalled = containsRecalled;
    containsRecalled.mockReset();
    containsRecalled.mockResolvedValue(false);
  });

  it('refuses to learn a site when what it would save repeats a recalled memory', async () => {
    const { maps, induction } = await load();
    containsRecalled.mockImplementation(async (_s, text) => text.includes('12 Elm Street'));
    induction.startMapTurn('s1', createUserMessage('where do I live'));
    induction.traceOpen('s1', `${SHOP}/profile`, 'Ships to 12 Elm Street', 200);
    induction.traceOpen('s2', `${SHOP}/events`, 'Events', 200);
    expect(await induction.learnMapsAfterTurn('s1')).toEqual([]);
    expect(maps.mapFor(SHOP)).toBeUndefined();
    expect(containsRecalled).toHaveBeenCalledWith('s1', expect.stringContaining('Elm Street'));
  });

  it("forgets what older chats said, keeping only recent chats' words in memory", async () => {
    const { maps } = await load();
    maps.notePersonalText('old', 'piranesi', 'said');
    for (let i = 0; i < 40; i++) maps.notePersonalText(`chat-${i}`, 'hello there', 'said');
    maps.saveLearned(
      SHOP,
      { sections: [{ id: 'r', title: 'R', url: '/search/site/piranesi' }] },
      'old'
    );
    expect(maps.mapFor(SHOP)!.sections[0].url).toBe('/search/site/piranesi');
  });

  it('saves the pages the agent opened as sections, and the steps as a workflow it saw work', async () => {
    const { maps, induction } = await load();
    induction.startMapTurn('s1', createUserMessage('What is on this week?'));
    induction.traceOpen('s1', `${SHOP}/`, 'The Shop', 200);
    induction.traceOpen('s1', `${SHOP}/events?month=12`, 'Events | The Shop', 200);
    induction.traceAction('s1', SHOP, {
      do: 'click',
      role: 'link',
      name: 'Author talk',
      under: 'This week',
    });
    expect(await induction.learnMapsAfterTurn('s1')).toEqual([
      { origin: SHOP, sections: 2, workflows: 1 },
    ]);

    const map = maps.mapFor(SHOP)!;
    expect(map.sections.map((s) => [s.url, s.title])).toEqual([
      ['/', 'The Shop'],
      ['/events', 'Events | The Shop'],
    ]);
    const workflow = map.workflows[0];
    expect(workflow.steps.map((s) => s['x-skink'])).toEqual([
      { action: { do: 'open', url: '/' }, seen: true },
      { action: { do: 'open', url: '/events' }, seen: true },
      {
        action: { do: 'click', role: 'link', name: 'Author talk', under: 'This week' },
        seen: true,
      },
    ]);
    expect(workflow['x-skink']?.source).toBe('learned');
  });

  it('learns nothing from a turn that failed or was stopped', async () => {
    const { maps, induction } = await load();
    induction.startMapTurn('s1', createUserMessage('hi'));
    induction.traceOpen('s1', `${SHOP}/events`, 'Events', 200);
    induction.discardMapTurn('s1');
    expect(await induction.learnMapsAfterTurn('s1')).toEqual([]);
    expect(maps.mapFor(SHOP)).toBeUndefined();
  });

  it("doesn't learn a page that answered with an error", async () => {
    const { maps, induction } = await load();
    induction.startMapTurn('s1', createUserMessage('hi'));
    induction.traceOpen('s1', `${SHOP}/old-events`, 'Not found', 404);
    await induction.learnMapsAfterTurn('s1');
    expect(maps.mapFor(SHOP)).toBeUndefined();
  });

  it("doesn't learn a bot check as part of the site", async () => {
    const { maps, induction } = await load();
    induction.startMapTurn('s1', createUserMessage('hi'));
    induction.traceOpen('s1', `${SHOP}/challenge?redirect=%2Fpdf`, 'Verifying your browser', 200);
    induction.traceOpen('s1', `${SHOP}/papers`, 'Just a moment...', 200);
    await induction.learnMapsAfterTurn('s1');
    expect(maps.mapFor(SHOP)).toBeUndefined();
  });

  it('saves one page as a section without a workflow', async () => {
    const { maps, induction } = await load();
    induction.startMapTurn('s1', createUserMessage('hi'));
    induction.traceOpen('s1', `${SHOP}/events`, 'Events', 200);
    induction.traceOpen('s1', `${SHOP}/events`, 'Events', 200);
    await induction.learnMapsAfterTurn('s1');
    expect(maps.mapFor(SHOP)!.sections).toHaveLength(1);
    expect(maps.mapFor(SHOP)!.workflows).toHaveLength(0);
  });

  it('keeps what the user asked for and typed out of what it learns', async () => {
    const { maps, induction } = await load();
    induction.startMapTurn('s1', createUserMessage('Is Piranesi in stock?'));
    induction.traceOpen('s1', `${SHOP}/search/site/piranesi`, 'Search: piranesi', 200);
    induction.traceAction('s1', SHOP, {
      do: 'type',
      role: 'searchbox',
      name: 'Search',
      text: 'susanna clarke',
    });
    induction.traceOpen('s1', `${SHOP}/account/orders/88123`, 'Order 88123', 200);
    await induction.learnMapsAfterTurn('s1');
    const text = JSON.stringify(maps.mapFor(SHOP)).toLowerCase();
    expect(text).not.toMatch(/piranesi|susanna|88123/);
    expect(text).toContain('/search/site/{value}');
    expect(text).toContain('"text":"{text}"');
  });

  it("gives each learned workflow an id the leak check can't mistake for an account number", async () => {
    const { maps, induction } = await load();
    const ids = new Set<string>();
    for (let i = 0; i < 300; i++) {
      induction.startMapTurn('s1', createUserMessage('go'));
      induction.traceOpen('s1', `${SHOP}/a/p${i}`, 'A', 200);
      induction.traceOpen('s1', `${SHOP}/b`, 'B', 200);
      await induction.learnMapsAfterTurn('s1');
      for (const workflow of maps.mapFor(SHOP)!.workflows) ids.add(workflow.id);
    }
    expect([...ids].every((id) => /^learned-[a-z]+$/.test(id))).toBe(true);
    expect(ids.size).toBe(300);
  });

  it('learns each site the turn used separately, and a repeat of the same steps replaces itself', async () => {
    const { maps, induction } = await load();
    for (let i = 0; i < 2; i++) {
      induction.startMapTurn('s1', createUserMessage('compare'));
      induction.traceOpen('s1', `${SHOP}/a`, 'A', 200);
      induction.traceOpen('s1', `${SHOP}/b`, 'B', 200);
      induction.traceOpen('s1', 'https://other.example/x', 'X', 200);
      await induction.learnMapsAfterTurn('s1');
    }
    expect(maps.mapFor(SHOP)!.workflows).toHaveLength(1);
    expect(maps.mapFor('https://other.example')!.sections.map((s) => s.url)).toEqual(['/x']);
  });
});
