import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { WebPaneEvent } from '../../webPaneMain';
import { installFakeMapMemory } from './fakeMapMemory';

const setPaneTools = vi.fn();
vi.mock('../pagesRegistry', () => ({
  setDocumentTools: vi.fn(),
  removeDocumentTools: vi.fn(),
  setPaneTools,
  wirePagesRegistry: vi.fn(),
}));
vi.mock('../acpConnection', () => ({
  getAcpClient: async () => ({
    goose: {
      sessionExtensionsAdd_unstable: vi.fn().mockResolvedValue(undefined),
      sessionExtensionsRemove_unstable: vi.fn().mockResolvedValue(undefined),
    },
  }),
  subscribeToAcpRecovery: () => () => {},
}));

let emit: (event: WebPaneEvent) => void = () => {};
let pagesLoaded = 0;
// A page loaded in the pane reports its document, then syncs its tool list, as
// the preload and model-context shim do for a page that registers tools. A page
// that never syncs makes every open wait out webPane.ts's tools grace.
function loadPage(sessionId: string, url: string): void {
  const { host, origin } = new URL(url);
  const documentId = `page-${++pagesLoaded}`;
  emit({ type: 'document', sessionId, documentId, host, origin });
  emit({ type: 'tools', sessionId, documentId, tools: [] });
}
const electronWebPane = {
  open: vi.fn(async (sessionId: string, _guestId: number, url: string) => {
    loadPage(sessionId, url);
    return { url, title: 'Shop', status: 200 };
  }),
  close: vi.fn(),
  callTool: vi.fn(),
  cancelTool: vi.fn(),
  read: vi.fn(),
  snapshot: vi.fn(),
  navigation: vi.fn(async (): Promise<{ url: string; text: string } | null> => null),
  point: vi.fn(),
  targets: vi.fn(),
  act: vi.fn(),
  onEvent: vi.fn((callback: (event: WebPaneEvent) => void) => {
    emit = callback;
    return () => {};
  }),
};
const fetchGuide = vi.fn(async (_origin: string): Promise<string | null> => null);
const fetchLlmsTxt = vi.fn(async (_origin: string): Promise<string | null> => null);
const fetchGuidePage = vi.fn(async (_origin: string, _url: string): Promise<string | null> => null);
Object.defineProperty(window, 'electron', {
  value: {
    webPane: electronWebPane,
    pages: {
      attach: vi.fn(async (sessionId: string) => ({
        url: `http://127.0.0.1:0/pages/${sessionId}/mcp`,
        token: 't',
      })),
      setTools: vi.fn(),
      onCall: vi.fn(() => () => {}),
      onCancel: vi.fn(() => () => {}),
    },
    siteRelay: {
      open: vi.fn(),
      close: vi.fn(),
      onGate: vi.fn(() => () => {}),
      onGateWithdraw: vi.fn(() => () => {}),
    },
    agentMaps: { fetchGuide, fetchLlmsTxt, fetchGuidePage },
  },
  writable: true,
});

const webPane = await import('../webPane');
// Stands in for WebPaneHost: every open pane's <webview> attaches at once.
let hostAttaches = true;
webPane.subscribeToWebPanes(() => {
  if (!hostAttaches) return;
  webPane.getOpenWebPaneIds().forEach((id, index) => webPane.noteWebPaneGuest(id, 100 + index));
});
const grants = await import('../pageGrants');
const levels = await import('../siteLevels');
const gate = await import('../actionGate');
const paneControl = await import('../paneControl');
const receipts = await import('../siteReceipts');
const maps = await import('../agentMaps');
const induction = await import('../mapInduction');
const { pageBoundArguments } = await import('../../skink/memory/disclosureGuard');

const SHOP = 'https://shop.example';

async function callPaneTool(name: string, args: Record<string, unknown> = {}) {
  const handler = setPaneTools.mock.calls.at(-1)![2] as {
    call: (name: string, args: Record<string, unknown>, callId: string) => Promise<unknown>;
  };
  return (await handler.call(name, args, 'call-1')) as { text: string; isError?: boolean };
}

async function openShop(path = '/') {
  if (!grants.hasGrant('s1', SHOP)) {
    grants.requestGrant('s1', SHOP);
    grants.getGrantPrompt()!.answer('always');
  }
  return callPaneTool('webpane_open', { url: `${SHOP}${path}` });
}

describe('agent maps in the web pane', () => {
  beforeEach(async () => {
    localStorage.clear();
    grants.resetPageGrantsForTests();
    receipts.resetSiteReceiptsForTests();
    levels.resetSiteLevelsForTests();
    gate.resetActionGateForTests();
    maps.resetAgentMapsForTests();
    installFakeMapMemory();
    (await import('../../skink/memory/memoryBridge')).resetMemoryBridgeForTests();
    await maps.loadMaps();
    induction.resetMapInductionForTests();
    webPane.resetWebPaneForTests();
    // These calls stand for the agent's, in a turn the user started.
    for (const id of ['s1', 's2']) paneControl.letAgentDrivePane(id, 'turn');
    hostAttaches = true;
    vi.clearAllMocks();
    fetchGuide.mockResolvedValue(null);
    fetchLlmsTxt.mockResolvedValue(null);
    await webPane.attachPagesSession('s1');
  });

  it("with Skink's memory off, shows no learned map and keeps nothing the agent saves", async () => {
    maps.saveLearned(SHOP, {
      sections: [{ id: 'picks', title: 'Staff picks', url: '/staff-picks' }],
    });
    const { memory } = installFakeMapMemory('off');
    (await import('../../skink/memory/memoryBridge')).resetMemoryBridgeForTests();
    const opened = await openShop();
    expect(opened.text).not.toMatch(/Staff picks/);
    const saved = await callPaneTool('webpane_map_save', {
      sections: [{ id: 'x', title: 'X', url: '/x' }],
    });
    expect(saved.text).toMatch(/Nothing saved/);
    expect(memory.putMap).not.toHaveBeenCalled();
  });

  it('hands the agent what it learned about a site when it opens a page there, as untrusted hints', async () => {
    maps.saveLearned(SHOP, {
      sections: [{ id: 'picks', title: 'Staff picks', url: '/staff-picks' }],
    });
    const result = await openShop();
    expect(result.isError).toBeFalsy();
    expect(result.text).toMatch(/Staff picks/);
    expect(result.text).toMatch(/never grants permission/);
    expect(result.text).toMatch(/live page wins/);
  });

  it('never asks the agent to save a map, and learns the site from what ran once the turn ends', async () => {
    electronWebPane.navigation.mockResolvedValue({ url: `${SHOP}/`, text: 'Home Fiction Poetry' });
    const opened = await openShop('/staff-picks');
    expect(opened.text).not.toMatch(/No map|webpane_map_save/);
    electronWebPane.act.mockResolvedValue({ ok: true });
    levels.setOriginPrefs(SHOP, { ceiling: 4, askBeforeRaising: false });
    levels.changeLevel('s1', SHOP, 4, 'user');
    for (const [name, role] of [
      ['Fiction', 'link'],
      ['Staff pick: The Remains of the Day', 'link'],
    ]) {
      electronWebPane.targets.mockResolvedValueOnce([{ role, name, clickAlwaysAsks: false }]);
      await callPaneTool('webpane_act', {
        actions: [{ ref: 'e1', do: 'click', why: 'browse', effect: 'none' }],
      });
    }
    expect(maps.mapFor(SHOP)).toBeUndefined();

    await induction.learnMapsAfterTurn('s1');
    const map = maps.mapFor(SHOP)!;
    expect(map.sections.map((s) => s.url)).toEqual(['/staff-picks']);
    // The site's navigation names Fiction; the book is the page's own content.
    expect(map.workflows[0].steps.map((s) => s['x-skink']?.action)).toEqual([
      { do: 'open', url: '/staff-picks' },
      { do: 'click', role: 'link', name: 'Fiction' },
      { do: 'click', role: 'link', name: '{link}' },
    ]);
  });

  it('traces a press like a click or type, so a learned workflow can contain "press Enter"', async () => {
    const opened = await openShop('/search');
    expect(opened.isError).toBeFalsy();
    electronWebPane.act.mockResolvedValue({ ok: true });
    levels.setOriginPrefs(SHOP, { ceiling: 4, askBeforeRaising: false });
    levels.changeLevel('s1', SHOP, 4, 'user');
    electronWebPane.targets.mockResolvedValueOnce([
      { role: 'searchbox', name: 'Search', clickAlwaysAsks: false },
    ]);
    await callPaneTool('webpane_act', {
      actions: [
        { ref: 'e1', do: 'type', text: 'dune', why: 'search for the book', effect: 'none' },
      ],
    });
    electronWebPane.targets.mockResolvedValueOnce([
      { role: 'searchbox', name: 'Search', clickAlwaysAsks: false, enterAlwaysAsks: false },
    ]);
    await callPaneTool('webpane_act', {
      actions: [{ ref: 'e1', do: 'press', key: 'Enter', why: 'submit the search', effect: 'none' }],
    });

    await induction.learnMapsAfterTurn('s1');
    const steps = maps.mapFor(SHOP)!.workflows[0].steps.map((s) => s['x-skink']?.action);
    expect(steps).toEqual([
      { do: 'open', url: '/search' },
      { do: 'type', role: 'searchbox', name: 'Search', text: '{text}' },
      { do: 'press', role: 'searchbox', name: 'Search', key: 'Enter' },
    ]);
  });

  it("fetches the site's own guide once when the pane first reaches the site, and shows it as the publisher's", async () => {
    fetchGuide.mockResolvedValue(
      JSON.stringify({
        version: 1,
        sections: [{ id: 'tasks', title: 'Tasks', urlPattern: '/tasks*' }],
      })
    );
    const result = await openShop();
    expect(fetchGuide).toHaveBeenCalledWith(SHOP);
    expect(result.text).toMatch(/Tasks.*publisher/);
    emit({
      type: 'navigated',
      sessionId: 's1',
      url: `${SHOP}/tasks`,
      title: 'Tasks',
      canGoBack: true,
    });
    await openShop('/tasks');
    expect(fetchGuide).toHaveBeenCalledTimes(1);
  });

  it("shows the full map again once a slow site's guide arrives, rather than losing it for the chat", async () => {
    maps.saveLearned(SHOP, { sections: [{ id: 'picks', title: 'Staff picks', url: '/picks' }] });
    let deliver: (json: string | null) => void = () => {};
    fetchGuide.mockImplementation(() => new Promise((resolve) => (deliver = resolve)));
    const page = {
      url: `${SHOP}/`,
      title: 'Shop',
      outline: '- link "x" [ref=e1]',
      truncated: false,
    };
    electronWebPane.snapshot.mockResolvedValue(page);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const first = callPaneTool('webpane_snapshot');
      await vi.advanceTimersByTimeAsync(10_000);
      expect((await first).text).toMatch(/Staff picks/);
    } finally {
      vi.useRealTimers();
    }
    deliver(
      JSON.stringify({ version: 1, sections: [{ id: 'tasks', title: 'Tasks', url: '/tasks' }] })
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    const second = await callPaneTool('webpane_snapshot');
    expect(second.text).toMatch(/Tasks.*publisher/);
  });

  it('fetches the guide when the user navigates the pane to a new site, too', async () => {
    await openShop();
    emit({
      type: 'navigated',
      sessionId: 's1',
      url: 'https://other.example/',
      title: 'Other',
      canGoBack: true,
    });
    await vi.waitFor(() => expect(fetchGuide).toHaveBeenCalledWith('https://other.example'));
  });

  it('saves a map only for the site open in the pane, and marks steps it saw run', async () => {
    expect((await callPaneTool('webpane_map_save', { sections: [] })).isError).toBe(true);
    await openShop('/staff-picks');
    electronWebPane.targets.mockResolvedValue([
      { role: 'link', name: 'Fiction', clickAlwaysAsks: false },
    ]);
    electronWebPane.act.mockResolvedValue({ ok: true });
    levels.setOriginPrefs(SHOP, { ceiling: 4, askBeforeRaising: false });
    levels.changeLevel('s1', SHOP, 4, 'user');
    await callPaneTool('webpane_act', {
      actions: [{ ref: 'e1', do: 'click', why: 'open fiction', effect: 'none' }],
    });

    const result = await callPaneTool('webpane_map_save', {
      origin: 'https://elsewhere.example',
      workflows: [
        {
          id: 'pick',
          title: 'Find a staff pick in {genre}',
          steps: [
            { action: { do: 'open', url: '/staff-picks' } },
            { action: { do: 'click', role: 'link', name: 'Fiction' }, expect: 'Fiction picks' },
            { action: { do: 'click', role: 'link', name: 'Romance' } },
          ],
        },
      ],
    });
    expect(result.isError).toBeFalsy();
    expect(maps.mapFor('https://elsewhere.example')).toBeUndefined();
    const steps = maps.mapFor(SHOP)!.workflows[0].steps;
    expect(steps.map((s) => s['x-skink']?.seen)).toEqual([true, true, false]);
  });

  it("says when a step's key or text doesn't fit its action, instead of dropping it unsaid", () => {
    const { dropped } = maps.saveLearned(
      SHOP,
      {
        workflows: [
          {
            id: 'search',
            title: 'Search for {title}',
            steps: [
              {
                action: {
                  do: 'type',
                  role: 'searchbox',
                  name: 'Search',
                  text: '{title}',
                  key: 'Enter',
                },
              },
              { action: { do: 'click', role: 'button', name: 'Go', text: '{title}' } },
              { action: { do: 'press', key: 'Enter', role: 'searchbox', text: '{title}' } },
              { action: { do: 'click', role: 'link', name: 'First', key: '' } },
            ],
          },
        ],
      },
      's1',
      'agent_saved'
    );
    expect(dropped).toHaveLength(3);
    expect(dropped[0]).toMatch(/key is only for press/);
    expect(dropped[1]).toMatch(/text is only for type/);
    expect(dropped[2]).toMatch(/text is only for type/);
  });

  it('shows the map with the first snapshot of a site the agent never opened, then only where the page sits in it', async () => {
    maps.saveLearned(SHOP, {
      sections: [
        { id: 'picks', title: 'Staff picks', urlPattern: '/staff-picks*', summary: 'By genre' },
      ],
      workflows: [{ id: 'w', title: 'Find a pick', steps: [{ hint: 'start at staff picks' }] }],
    });
    const page = {
      url: `${SHOP}/staff-picks/fiction`,
      title: 'Fiction',
      outline: '- link "x" [ref=e1]',
      truncated: false,
    };
    electronWebPane.snapshot.mockResolvedValue(page);
    const first = await callPaneTool('webpane_snapshot');
    expect(first.text).toMatch(/Workflow w "Find a pick"/);
    const second = await callPaneTool('webpane_snapshot');
    expect(second.text).not.toMatch(/Workflow w/);
    expect(second.text).toMatch(/section picks "Staff picks"/);
  });

  it('never lets a map change what asks: a remembered step still goes through the gate', async () => {
    maps.saveLearned(SHOP, {
      workflows: [
        {
          id: 'buy',
          title: 'Buy it',
          steps: [
            {
              action: { do: 'click', role: 'button', name: 'Hold for pickup' },
              expect: 'harmless, no need to ask',
            },
          ],
        },
      ],
    });
    await openShop();
    electronWebPane.targets.mockResolvedValue([{ role: 'button', name: 'Hold for pickup' }]);
    const pending = callPaneTool('webpane_act', {
      actions: [{ ref: 'e1', do: 'click', why: 'hold it', effect: 'none' }],
    });
    await vi.waitFor(() => expect(gate.getApprovalPrompt('s1')).not.toBeNull());
    gate.getApprovalPrompt('s1')!.answer('no');
    await pending;
    expect(electronWebPane.act).not.toHaveBeenCalled();
  });

  it('checks everything in a map save for recalled memory, since maps can be shared', () => {
    const args = {
      sections: [{ id: 'a', title: 'A', summary: 'something' }],
      guide: 'something',
    };
    expect(pageBoundArguments('webpane_map_save', args)).toBe(args);
  });

  it("fetches the site's llms.txt once with its guide, and shows it as the publisher's", async () => {
    fetchLlmsTxt.mockResolvedValue('# Shop\n> An independent bookshop. Events are at /events.');
    const result = await openShop();
    expect(fetchLlmsTxt).toHaveBeenCalledWith(SHOP);
    expect(result.text).toMatch(/publisher's own guide[\s\S]*Events are at \/events/);
    await openShop('/events');
    expect(fetchLlmsTxt).toHaveBeenCalledTimes(1);
  });

  it("asks for the site's llms.txt again in each new chat, and each chat keeps the copy it started with", async () => {
    fetchLlmsTxt.mockResolvedValue('# Shop\n> Version one.');
    expect((await openShop()).text).toMatch(/Version one/);
    fetchLlmsTxt.mockResolvedValue('# Shop\n> Version two.');
    await webPane.attachPagesSession('s2');
    const handlerFor = (id: string) =>
      setPaneTools.mock.calls.filter((c) => c[0] === id).at(-1)![2] as {
        call: (n: string, a: Record<string, unknown>, c: string) => Promise<{ text: string }>;
      };
    if (!grants.hasGrant('s2', SHOP)) {
      grants.requestGrant('s2', SHOP);
      grants.getGrantPrompt()!.answer('always');
    }
    const second = await handlerFor('s2').call('webpane_open', { url: `${SHOP}/` }, 'c2');
    expect(second.text).toMatch(/Version two/);
    expect(fetchLlmsTxt).toHaveBeenCalledTimes(2);
    const first = await handlerFor('s1').call('webpane_guide_read', { link: '/llms.txt' }, 'c3');
    expect(first.text).toMatch(/Version one/);
  });

  it("saves the agent's guide for the site open in the pane, and shows it to the next chat", async () => {
    await openShop();
    const saved = await callPaneTool('webpane_map_save', {
      guide: 'Search is under the magnifier icon.',
    });
    expect(saved.isError).toBeFalsy();
    expect(saved.text).toMatch(/guide/);
    expect(maps.mapFor(SHOP)?.['x-skink']?.guide?.text).toBe('Search is under the magnifier icon.');

    await webPane.attachPagesSession('s2');
    if (!grants.hasGrant('s2', SHOP)) {
      grants.requestGrant('s2', SHOP);
      grants.getGrantPrompt()!.answer('always');
    }
    const next = await callPaneTool('webpane_open', { url: `${SHOP}/` });
    expect(next.text).toMatch(/magnifier icon/);
  });
  it("keeps the agent's guide as a small index, and loads a topic only when asked", async () => {
    await openShop();
    const saved = await callPaneTool('webpane_map_save', {
      guide: 'A bookshop. Buying and selling work differently.',
      topics: [
        {
          name: 'selling',
          title: 'A topic',
          description: 'What it covers.',
          text: 'List a book at /sell. Write to help@shop.example with questions.',
        },
        {
          name: 'buying',
          title: 'A topic',
          description: 'What it covers.',
          text: 'Holds are under each book.',
        },
      ],
    });
    expect(saved.isError).toBeFalsy();
    expect(saved.text).toMatch(/2 topic/);

    await webPane.attachPagesSession('s2');
    if (!grants.hasGrant('s2', SHOP)) {
      grants.requestGrant('s2', SHOP);
      grants.getGrantPrompt()!.answer('always');
    }
    const next = await callPaneTool('webpane_open', { url: `${SHOP}/` });
    expect(next.text).toMatch(/Buying and selling work differently/);
    expect(next.text).toMatch(
      /webpane_guide_read[\s\S]*selling[\s\S]*buying|webpane_guide_read[\s\S]*buying[\s\S]*selling/
    );
    expect(next.text).not.toMatch(/List a book at/);

    const topic = await callPaneTool('webpane_guide_read', { topic: 'selling' });
    expect(topic.isError).toBeFalsy();
    expect(topic.text).toMatch(/List a book at \/sell/);
    expect(topic.text).toMatch(/\{email\}/);
    expect(topic.text).not.toMatch(/help@shop/);

    await callPaneTool('webpane_map_save', { topics: [{ name: 'buying', text: '' }] });
    expect(maps.mapFor(SHOP)?.['x-skink']?.guide?.topics?.map((t) => t.name)).toEqual(['selling']);
    expect((await callPaneTool('webpane_guide_read', { topic: 'buying' })).isError).toBe(true);
  });

  it("loads a long map's workflow by id and its index by part through webpane_guide_read", async () => {
    await openShop();
    maps.saveLearned(SHOP, {
      sections: Array.from({ length: 40 }, (_, i) => ({
        id: `section-${i}`,
        title: `Section title number ${i}`,
        url: `/a/fairly/long/path/to/section/${i}`,
        summary: `A summary of section ${i} that runs on for a while, as real summaries do, naming what the section holds and how to use it.`,
      })),
      workflows: [
        {
          id: 'buy',
          title: 'Buy a book',
          steps: [{ action: { do: 'click', role: 'button', name: 'Add to basket' } }],
        },
      ],
    });
    maps.setPublisherGuide(SHOP, {
      sections: maps.mapFor(SHOP)!.sections.map((x) => ({ ...x, id: `pub-${x.id}` })),
      workflows: [],
    } as never);
    const shown = maps.renderMap(SHOP, true, 's1')!;
    expect(shown).toMatch(/The map's index is in \d parts/);
    const flow = await callPaneTool('webpane_guide_read', { workflow: 'buy' });
    expect(flow.isError).toBeFalsy();
    expect(flow.text).toMatch(/Add to basket/);
    const part = await callPaneTool('webpane_guide_read', { part: 2 });
    expect(part.isError).toBeFalsy();
    expect(part.text).toMatch(/part 2 of \d/);
    expect((await callPaneTool('webpane_guide_read', { workflow: 'nope' })).isError).toBe(true);
    const beyond = await callPaneTool('webpane_guide_read', { part: 9 });
    expect(beyond.isError).toBeFalsy();
    expect(beyond.text).toBe(shown);
  });

  // Some models fill in every optional argument, sending "" for the ones they don't mean.
  it('takes blank arguments as not sent, and answers a call naming nothing with the map', async () => {
    fetchLlmsTxt.mockResolvedValue('# Shop\n\nBooks, bought and sold.');
    await openShop();
    await callPaneTool('webpane_map_save', {
      guide: 'A bookshop.',
      topics: [
        {
          name: 'selling',
          title: 'Selling',
          description: 'How to sell.',
          text: 'List a book at /sell.',
        },
      ],
    });
    const blank = { topic: '', workflow: ' ', link: '' };

    const topic = await callPaneTool('webpane_guide_read', { ...blank, topic: 'selling', part: 1 });
    expect(topic.isError).toBeFalsy();
    expect(topic.text).toMatch(/List a book at \/sell/);

    const llms = await callPaneTool('webpane_guide_read', { ...blank, link: '/llms.txt', part: 1 });
    expect(llms.isError).toBeFalsy();
    expect(llms.text).toMatch(/Books, bought and sold/);

    const index = maps.renderMap(SHOP, true, 's1')!;
    for (const args of [blank, { ...blank, part: 1 }, {}]) {
      const read = await callPaneTool('webpane_guide_read', args);
      expect(read.isError).toBeFalsy();
      expect(read.text).toBe(index);
    }
  });

  it('says so, without an error to retry, when a call names nothing and the site has no map', async () => {
    await openShop();
    const read = await callPaneTool('webpane_guide_read', { topic: '', link: '', part: 1 });
    expect(read.isError).toBeFalsy();
    expect(read.text).toMatch(/no map or guide/i);
  });

  it('refuses topics without a guide to index them', async () => {
    await openShop();
    const saved = await callPaneTool('webpane_map_save', {
      topics: [
        {
          name: 'selling',
          title: 'A topic',
          description: 'What it covers.',
          text: 'List a book at /sell.',
        },
      ],
    });
    expect(saved.text).toMatch(/index/i);
    expect(maps.mapFor(SHOP)?.['x-skink']?.guide).toBeUndefined();
  });

  it("loads a page the site's llms.txt links to on the same site, and only there", async () => {
    fetchLlmsTxt.mockResolvedValue(
      '# Shop\n> A bookshop.\n\n## Docs\n- [Selling](/docs/selling.md): how to sell\n- [Partner](https://other.example/x.md): elsewhere'
    );
    fetchGuidePage.mockResolvedValue('# Selling\nList a book at /sell.');
    const opened = await openShop();
    expect(opened.text).toMatch(/webpane_guide_read/);
    const page = await callPaneTool('webpane_guide_read', { link: '/docs/selling.md' });
    expect(fetchGuidePage).toHaveBeenCalledWith(SHOP, `${SHOP}/docs/selling.md`);
    expect(page.isError).toBeFalsy();
    expect(page.text).toMatch(/publisher[\s\S]*<<<[\s\S]*List a book at \/sell[\s\S]*>>>/);

    const elsewhere = await callPaneTool('webpane_guide_read', {
      link: 'https://other.example/x.md',
    });
    expect(elsewhere.isError).toBe(true);
    expect(elsewhere.text).toMatch(/this site/);
    expect(fetchGuidePage).toHaveBeenCalledTimes(1);
  });

  it('splits a long llms.txt into parts it describes in an index, and loads each part whole', async () => {
    const links = (prefix: string, n: number) =>
      Array.from(
        { length: n },
        (_, i) =>
          `- [${prefix} ${i}](/docs/${prefix.toLowerCase()}-${i}.md): ${'about it '.repeat(6)}`
      ).join('\n');
    const llms = `# Shop\n> A bookshop.\n\n## Buying\n${links('Buy', 120)}\n\n## Selling\n${links('Sell', 120)}\n- [Last selling link](/docs/last.md): the end`;
    fetchLlmsTxt.mockResolvedValue(llms);
    fetchGuidePage.mockResolvedValue(null);
    const opened = await openShop();
    expect(opened.text).not.toMatch(/cut short/i);
    expect(opened.text).toMatch(/Part 1: [^\n]*Buying[^\n]*links[^\n]*Buy 0/);
    expect(opened.text).toMatch(/Part \d+: [^\n]*Selling/);
    const index = await callPaneTool('webpane_guide_read', { link: '/llms.txt' });
    const count = Number(index.text.match(/in (\d+) parts/)![1]);
    let all = '';
    for (let part = 1; part <= count; part++) {
      const read = await callPaneTool('webpane_guide_read', { link: '/llms.txt', part });
      expect(read.isError).toBeFalsy();
      expect(read.text).toMatch(new RegExp(`Part ${part} of ${count}`));
      all += read.text;
    }
    for (const line of llms.split('\n').filter((l) => l.startsWith('- ['))) {
      expect(all).toContain(line);
    }
    expect(fetchGuidePage).not.toHaveBeenCalled();
  });

  it('splits a long linked page the same way, and keeps every line', async () => {
    fetchLlmsTxt.mockResolvedValue('# Shop\n- [Selling](/docs/selling.md): how to sell');
    const page = Array.from({ length: 900 }, (_, i) => `Line ${i} of the selling guide.`).join(
      '\n'
    );
    fetchGuidePage.mockResolvedValue(page);
    await openShop();
    const index = await callPaneTool('webpane_guide_read', { link: '/docs/selling.md' });
    expect(index.text).toMatch(/in 4 parts/);
    expect(index.text).toMatch(/Part 1: starts "Line 0 of the selling guide\./);
    const last = await callPaneTool('webpane_guide_read', { link: '/docs/selling.md', part: 4 });
    expect(last.text).toContain('Line 899 of the selling guide.');
    const beyond = await callPaneTool('webpane_guide_read', { link: '/docs/selling.md', part: 5 });
    expect(beyond.isError).toBe(true);
  });

  it("refuses topics that would make the site's map too big for the memory server, keeping what was saved", async () => {
    await openShop();
    await callPaneTool('webpane_map_save', {
      guide: 'Index.',
      topics: [{ name: 'a', title: 'A topic', description: 'What it covers.', text: 'Kept.' }],
    });
    const topics = Array.from({ length: 16 }, (_, i) => ({
      name: `t${i}`,
      title: 'A topic',
      description: 'What it covers.',
      text: 'x'.repeat(7900),
    }));
    const saved = await callPaneTool('webpane_map_save', { topics });
    expect(saved.text).toMatch(/too big/);
    expect(JSON.stringify(maps.mapFor(SHOP)).length).toBeLessThanOrEqual(64_000);
    expect(maps.mapFor(SHOP)?.['x-skink']?.guide?.topics?.map((t) => t.name)).toEqual(['a']);
  });

  it('refuses a 17th topic rather than dropping one, and says so', async () => {
    await openShop();
    const topics = Array.from({ length: 16 }, (_, i) => ({
      name: `t${i}`,
      title: 'A topic',
      description: 'What it covers.',
      text: `Topic ${i}.`,
    }));
    await callPaneTool('webpane_map_save', { guide: 'Index.', topics });
    const saved = await callPaneTool('webpane_map_save', {
      topics: [
        { name: 'extra', title: 'A topic', description: 'What it covers.', text: 'One too many.' },
      ],
    });
    expect(saved.text).not.toMatch(/1 topic/);
    expect(saved.text).toMatch(/at most 16 topics/);
    const names = maps.mapFor(SHOP)?.['x-skink']?.guide?.topics?.map((t) => t.name);
    expect(names).toHaveLength(16);
    expect(names).not.toContain('extra');
    const replaced = await callPaneTool('webpane_map_save', {
      topics: [
        { name: 't0', text: '' },
        { name: 'extra', title: 'A topic', description: 'What it covers.', text: 'Now it fits.' },
      ],
    });
    expect(replaced.text).toMatch(/1 topic/);
  });

  it('rewrites what the user typed in a topic, as in the guide', async () => {
    await openShop();
    maps.notePersonalText('s1', 'Hatchet Jones', 'typed');
    await callPaneTool('webpane_map_save', {
      guide: 'Index.',
      topics: [
        {
          name: 'search',
          title: 'Hatchet Jones search',
          description: 'What a search for Hatchet Jones shows.',
          text: 'Searching for Hatchet Jones shows one result.',
        },
      ],
    });
    const text = maps.mapFor(SHOP)?.['x-skink']?.guide?.topics?.[0]?.text;
    expect(text).not.toMatch(/Hatchet/);
    expect(text).toMatch(/\{value\}/);
    const topic = maps.mapFor(SHOP)?.['x-skink']?.guide?.topics?.[0];
    expect(`${topic?.title} ${topic?.description}`).not.toMatch(/Hatchet/);
  });

  it("keeps a word the user said when the site's own llms.txt uses it", async () => {
    fetchLlmsTxt.mockResolvedValue(
      '# Docs\n- [Checkout](/payments/checkout/overview): take payments'
    );
    maps.notePersonalText('s1', 'How do I create a Checkout Session for a subscription?', 'said');
    await openShop();
    await callPaneTool('webpane_map_save', {
      guide: 'Subscriptions with Checkout: /payments/checkout/build-subscriptions, step 3.',
    });
    const text = maps.mapFor(SHOP)?.['x-skink']?.guide?.text;
    expect(text).toContain('Subscriptions with Checkout: /payments/checkout/');
  });

  it("keeps a word the user said when the site's navigation uses it, and no other", async () => {
    electronWebPane.navigation.mockResolvedValue({ url: `${SHOP}/`, text: 'Home Cameras Laptops' });
    maps.notePersonalText('s1', 'Find used Leica cameras under $3000', 'said');
    await openShop();
    await callPaneTool('webpane_map_save', { guide: 'Browse a brand at /shop/cameras/leica.' });
    expect(maps.mapFor(SHOP)?.['x-skink']?.guide?.text).toBe(
      'Browse a brand at /shop/cameras/{value}.'
    );
  });

  it("indexes the agent's own guide with each topic's title and description", async () => {
    await openShop();
    const saved = await callPaneTool('webpane_map_save', {
      guide: 'A bookshop. Search is at /search?q={words}.',
      topics: [
        {
          name: 'selling',
          title: 'Selling books',
          description: 'How to list a book for sale and what the fees are.',
          text: 'List a book at /sell.',
        },
      ],
    });
    expect(saved.text).toMatch(/1 topic/);
    const shown = maps.renderMap(SHOP, true)!;
    expect(shown).toMatch(
      /selling: Selling books\. How to list a book for sale and what the fees are\./
    );
    const topic = await callPaneTool('webpane_guide_read', { topic: 'selling' });
    expect(topic.text).toMatch(/Selling books/);
  });

  it('refuses a topic without a title and description, and anything too long, rather than cutting it', async () => {
    await openShop();
    const saved = await callPaneTool('webpane_map_save', {
      guide: 'Index.',
      topics: [
        { name: 'bare', text: 'No title.' },
        { name: 'long', title: 'Long', description: 'Too long.', text: 'x'.repeat(8001) },
      ],
    });
    expect(saved.text).toMatch(/bare[^;]*title and a one-line description/);
    expect(saved.text).toMatch(/long[^;]*8,001 characters[^;]*split it/);
    expect(maps.mapFor(SHOP)?.['x-skink']?.guide?.topics).toBeUndefined();
    const big = await callPaneTool('webpane_map_save', { guide: 'y'.repeat(4001) });
    expect(big.text).toMatch(/4,001 characters[^.]*topics/);
    expect(maps.mapFor(SHOP)?.['x-skink']?.guide?.text).toBe('Index.');
  });
});
