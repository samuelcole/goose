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
    maps.noteSiteNavigation(SHOP, 'Events This week Author talk');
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

  it('traces a press with its key, distinct from two presses of different keys on the same field', async () => {
    const { maps, induction } = await load();
    induction.startMapTurn('s1', createUserMessage('add a todo'));
    induction.traceOpen('s1', `${SHOP}/todos`, 'Todos', 200);
    induction.traceAction('s1', SHOP, {
      do: 'type',
      role: 'textbox',
      name: 'New todo',
      text: 'buy milk',
    });
    induction.traceAction('s1', SHOP, {
      do: 'press',
      role: 'textbox',
      name: 'New todo',
      key: 'Enter',
    });
    expect(await induction.learnMapsAfterTurn('s1')).toEqual([
      { origin: SHOP, sections: 1, workflows: 1 },
    ]);
    const steps = maps.mapFor(SHOP)!.workflows[0].steps.map((s) => s['x-skink']?.action);
    expect(steps).toEqual([
      { do: 'open', url: '/todos' },
      { do: 'type', role: 'textbox', name: 'New todo', text: '{text}' },
      { do: 'press', role: 'textbox', name: 'New todo', key: 'Enter' },
    ]);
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
      induction.traceAction('s1', SHOP, { do: 'click', role: 'button', name: 'Next' });
      await induction.learnMapsAfterTurn('s1');
      for (const workflow of maps.mapFor(SHOP)!.workflows) ids.add(workflow.id);
    }
    expect([...ids].every((id) => /^learned-[a-z]+$/.test(id))).toBe(true);
    expect(ids.size).toBe(300);
  });

  // Most tasks are reading: open a kind of page and read it. Repeating one is
  // as worth a tool as repeating a search, so it's learned as a small workflow.
  it('learns reading a kind of page as a workflow, and reports the second read as repeated', async () => {
    const { maps, induction } = await load();
    const read = async (n: number) => {
      induction.startMapTurn('s1', createUserMessage('what is this book about?'));
      induction.traceOpen('s1', `${SHOP}/ebooks/${n}`, `Book ${n}`, 200);
      induction.traceRead('s1', `${SHOP}/ebooks/${n}`);
      return induction.learnMapsAfterTurn('s1');
    };
    const first = await read(1342);
    expect(first[0].repeated).toBeUndefined();
    const workflow = maps.mapFor(SHOP)!.workflows[0];
    expect(workflow.title).toBe('Read Ebooks › {n}');
    expect(workflow.steps[0]['x-skink']?.action).toEqual({ do: 'open', url: '/ebooks/{n}' });
    expect(workflow.steps.at(-1)?.hint).toMatch(/read/i);
    const second = await read(84);
    expect(second[0].repeated).toEqual([workflow.id]);
  });

  it('learns a read of the page already showing, opened in an earlier turn, by its title', async () => {
    const { maps, induction } = await load();
    induction.startMapTurn('s1', createUserMessage('and who wrote it?'));
    induction.traceRead('s1', `${SHOP}/books/Emma`, 'Emma | The Shop');
    expect(await induction.learnMapsAfterTurn('s1')).toEqual([
      { origin: SHOP, sections: 1, workflows: 1 },
    ]);
    expect(maps.mapFor(SHOP)!.workflows[0].title).toBe('Read Books › {name}');
    expect(maps.mapFor(SHOP)!.sections[0].urlPattern).toBe('/books/{name}');
  });

  it('learns no reading workflow from a page opened but never read', async () => {
    const { maps, induction } = await load();
    induction.startMapTurn('s1', createUserMessage('open it'));
    induction.traceOpen('s1', `${SHOP}/ebooks/1342`, 'Book', 200);
    await induction.learnMapsAfterTurn('s1');
    expect(maps.mapFor(SHOP)!.workflows).toHaveLength(0);
  });

  it('keeps the steps as the workflow when a turn both acted and read', async () => {
    const { maps, induction } = await load();
    induction.startMapTurn('s1', createUserMessage('find dune'));
    induction.traceOpen('s1', `${SHOP}/`, 'The Shop', 200);
    induction.traceAction('s1', SHOP, { do: 'type', role: 'searchbox', name: 'Search', text: 'x' });
    induction.traceAction('s1', SHOP, { do: 'click', role: 'button', name: 'Go' });
    induction.traceRead('s1', `${SHOP}/search`);
    await induction.learnMapsAfterTurn('s1');
    const workflows = maps.mapFor(SHOP)!.workflows;
    expect(workflows).toHaveLength(1);
    expect(workflows[0].title).not.toMatch(/^Read /);
  });

  it('counts the turns a learned workflow worked in, and reports the second as repeated', async () => {
    const { induction } = await load();
    const search = async (query: string) => {
      induction.startMapTurn('s1', createUserMessage(`find ${query}`));
      induction.traceOpen('s1', `${SHOP}/`, 'The Shop', 200);
      induction.traceAction('s1', SHOP, {
        do: 'type',
        role: 'searchbox',
        name: 'Search',
        text: query,
      });
      induction.traceAction('s1', SHOP, { do: 'click', role: 'button', name: 'Go' });
      return induction.learnMapsAfterTurn('s1');
    };
    const first = await search('piranesi');
    expect(first[0].repeated).toBeUndefined();
    const second = await search('dune');
    expect(second[0].repeated).toHaveLength(1);
    // Until a distill turn completes for it, each later run offers it again,
    // so one that was missed (the user was quick with the next message) isn't lost.
    expect((await search('emma'))[0].repeated).toEqual(second[0].repeated);
    const { markDistilled } = await import('../agentMaps');
    markDistilled(SHOP, second[0].repeated![0]);
    expect(await search('ulysses')).toEqual([{ origin: SHOP, sections: 1, workflows: 1 }]);

    // The count is kept with the map, so a restart doesn't make a later run look like the second.
    const reloaded = await load();
    const workflow = reloaded.maps.mapFor(SHOP)!.workflows[0];
    expect(workflow.id).toBe(second[0].repeated![0]);
    expect(workflow['x-skink']?.runs).toBe(4);
    expect(workflow['x-skink']?.distilled).toBe(true);
  });

  it('learns each site the turn used separately, and a repeat of the same steps replaces itself', async () => {
    const { maps, induction } = await load();
    for (let i = 0; i < 2; i++) {
      induction.startMapTurn('s1', createUserMessage('compare'));
      induction.traceOpen('s1', `${SHOP}/a`, 'A', 200);
      induction.traceOpen('s1', `${SHOP}/b`, 'B', 200);
      induction.traceAction('s1', SHOP, { do: 'click', role: 'button', name: 'Next' });
      induction.traceOpen('s1', 'https://other.example/x', 'X', 200);
      await induction.learnMapsAfterTurn('s1');
    }
    expect(maps.mapFor(SHOP)!.workflows).toHaveLength(1);
    expect(maps.mapFor('https://other.example')!.sections.map((s) => s.url)).toEqual(['/x']);
  });

  it("keeps a page's own content out of the steps it learns, naming only what the site uses for its structure", async () => {
    const { maps, induction } = await load();
    induction.startMapTurn('s1', createUserMessage('what is on tomorrow'));
    maps.noteSiteNavigation(SHOP, 'Home Events Calendar');
    induction.traceOpen('s1', `${SHOP}/home`, 'Home', 200);
    induction.traceAction('s1', SHOP, {
      do: 'click',
      role: 'button',
      name: 'Events',
      under: 'Events',
    });
    induction.traceAction('s1', SHOP, {
      do: 'click',
      role: 'link',
      name: 'Open Architecture (v0.4).pdf 1.9 MB',
      under: 'See you soon - Building the Stack',
    });
    induction.traceAction('s1', SHOP, { do: 'click', role: 'link', name: 'Calendar' });
    await induction.learnMapsAfterTurn('s1');
    const steps = maps.mapFor(SHOP)!.workflows[0].steps.map((s) => s['x-skink']?.action);
    expect(steps).toEqual([
      { do: 'open', url: '/home' },
      { do: 'click', role: 'button', name: 'Events', under: 'Events' },
      { do: 'click', role: 'link', name: '{link}', under: '{heading}' },
      { do: 'click', role: 'link', name: 'Calendar' },
    ]);
    expect(JSON.stringify(maps.mapFor(SHOP))).not.toMatch(/Architecture|Building/);
  });

  it('names a page by its site when the leak check leaves its own title mostly placeholders', async () => {
    const { maps, induction } = await load();
    const WIKI = 'https://en.wikipedia.org';
    induction.startMapTurn('s1', createUserMessage('summarize the history of the internet'));
    induction.traceOpen(
      's1',
      `${WIKI}/wiki/History_of_the_Internet`,
      'History of the Internet - Wikipedia',
      200
    );
    induction.traceOpen('s1', `${SHOP}/search/site/internet`, 'Search: internet', 200);
    await induction.learnMapsAfterTurn('s1');
    expect(maps.mapFor(WIKI)!.sections.map((s) => [s.urlPattern, s.title])).toEqual([
      ['/wiki/{name}', 'Wiki › {name}'],
    ]);
    expect(maps.mapFor(SHOP)!.sections[0].title).toBe('Search: {value}');
  });

  it('starts a learned workflow at a page it opened, and skips one with a single step after it', async () => {
    const { maps, induction } = await load();
    induction.startMapTurn('s1', createUserMessage('hi'));
    induction.traceAction('s1', SHOP, { do: 'click', role: 'button', name: 'Back' });
    induction.traceOpen('s1', `${SHOP}/home`, 'Home', 200);
    induction.traceAction('s1', SHOP, { do: 'click', role: 'button', name: 'Events' });
    induction.traceAction('s1', SHOP, { do: 'click', role: 'button', name: 'More' });
    induction.traceOpen('s1', 'https://other.example/', 'Other', 200);
    induction.traceAction('s1', 'https://other.example', {
      do: 'click',
      role: 'button',
      name: 'Overview',
    });
    await induction.learnMapsAfterTurn('s1');
    expect(maps.mapFor(SHOP)!.workflows[0].steps[0]['x-skink']?.action).toEqual({
      do: 'open',
      url: '/home',
    });
    expect(maps.mapFor(SHOP)!.workflows[0].steps).toHaveLength(3);
    expect(maps.mapFor('https://other.example')!.workflows).toHaveLength(0);
  });

  it('drops bot-check pages learned before they were recognized, when maps load', async () => {
    const fake = installFakeMapMemory();
    const OR = 'https://openreview.net';
    const section = (id: string, title: string, url: string) => ({
      id,
      title,
      url,
      'x-skink': { source: 'learned' },
    });
    fake.maps.set(OR, {
      version: 1,
      sections: [section('challenge', 'Verifying your browser | OpenReview', '/challenge')],
      workflows: [],
    });
    fake.maps.set(SHOP, {
      version: 1,
      sections: [
        section('home', 'The Shop', '/'),
        section('papers', 'Just a moment...', '/papers'),
      ],
      workflows: [],
    });
    const { maps } = await load();
    expect(maps.mapFor(OR)).toBeUndefined();
    expect(maps.mapFor(SHOP)!.sections.map((s) => s.id)).toEqual(['home']);
    await vi.waitFor(() => expect(fake.maps.has(OR)).toBe(false));
    expect((fake.maps.get(SHOP) as { sections: unknown[] }).sections).toHaveLength(1);
  });

  it("doesn't keep a name too short to check against the site's words", async () => {
    const { maps, induction } = await load();
    induction.startMapTurn('s1', createUserMessage('message my friend'));
    maps.noteSiteNavigation(SHOP, 'Home Friends Messages');
    induction.traceOpen('s1', `${SHOP}/friends`, 'Friends', 200);
    induction.traceAction('s1', SHOP, { do: 'click', role: 'link', name: 'Jo', under: 'To Do' });
    induction.traceAction('s1', SHOP, { do: 'click', role: 'link', name: 'Messages' });
    await induction.learnMapsAfterTurn('s1');
    expect(maps.mapFor(SHOP)!.workflows[0].steps[1]['x-skink']?.action).toEqual({
      do: 'click',
      role: 'link',
      name: '{link}',
      under: '{heading}',
    });
  });

  it('drops bot-check pages from maps moved over from the old local store too', async () => {
    const fake = installFakeMapMemory();
    const OR = 'https://openreview.net';
    localStorage.setItem(
      'goose.agentMaps',
      JSON.stringify({
        [OR]: {
          version: 1,
          sections: [{ id: 'challenge', title: 'Verifying your browser', url: '/challenge' }],
          workflows: [],
        },
      })
    );
    const { maps } = await load();
    expect(maps.mapFor(OR)).toBeUndefined();
    await vi.waitFor(() => expect(fake.maps.has(OR)).toBe(false));
  });
});
