import { beforeEach, describe, expect, it, vi } from 'vitest';
import { installFakeMapMemory } from './fakeMapMemory';

const submitHiddenTurn = vi.fn();
vi.mock('../chatSessionController', () => ({
  acpChatSessionController: { submitHiddenTurn },
}));

const SHOP = 'https://shop.example';

async function load() {
  vi.resetModules();
  const maps = await import('../agentMaps');
  const distill = await import('../distill');
  await maps.loadMaps();
  return { maps, distill };
}

function blockText(): string {
  const blocks = submitHiddenTurn.mock.calls[0][1] as Array<{ resource: { text: string } }>;
  return blocks.map((b) => b.resource.text).join('\n');
}

describe('distilling a repeated task into a tool or guide topic', () => {
  beforeEach(() => {
    localStorage.clear();
    installFakeMapMemory();
    submitHiddenTurn.mockReset();
    submitHiddenTurn.mockResolvedValue({ status: 'completed', text: '' });
  });

  it('runs one hidden turn for a workflow that worked a second time, with its steps and the site tools', async () => {
    const { maps, distill } = await load();
    maps.saveLearned(SHOP, {
      workflows: [
        {
          id: 'learned-abc',
          title: 'Reach Search results',
          steps: [
            { section: 'home', action: { do: 'open', url: '/' } },
            { action: { do: 'type', role: 'searchbox', name: 'Search', text: '{text}' } },
            { action: { do: 'click', role: 'button', name: 'Go' } },
          ],
        },
      ],
    });
    await distill.distillAfterTurn('s1', [
      { origin: SHOP, sections: 1, workflows: 1, repeated: ['learned-abc'] },
    ]);
    expect(submitHiddenTurn).toHaveBeenCalledTimes(1);
    expect(submitHiddenTurn.mock.calls[0][0]).toBe('s1');
    const text = blockText();
    expect(text).toContain(SHOP);
    expect(text).toContain('Reach Search results');
    expect(text).toContain('Search');
    expect(text).toContain('webpane_tool_save');
    expect(text).toContain('<skink-learned>');
    expect(text).toMatch(/no tools of your own yet/i);
  });

  it('tells the agent a repeated read wants a tool that returns what it read', async () => {
    const { maps, distill } = await load();
    maps.saveLearned(SHOP, {
      workflows: [
        {
          id: 'learned-read-abc',
          title: 'Read Ebooks › {n}',
          steps: [
            { section: '/ebooks/{n}', action: { do: 'open', url: '/ebooks/{n}' } },
            { hint: 'Read what the page shows' },
          ],
        },
      ],
    });
    await distill.distillAfterTurn('s1', [
      { origin: SHOP, sections: 1, workflows: 1, repeated: ['learned-read-abc'] },
    ]);
    const text = blockText();
    expect(text).toMatch(/you read this kind of page/i);
    expect(text).toMatch(/returns what you (read|looked for)/i);
  });

  it("names the site's existing tools, and the ones that are failing, so it can fix one instead", async () => {
    const { maps, distill } = await load();
    maps.saveLearned(SHOP, {
      workflows: [
        {
          id: 'learned-abc',
          title: 'Reach Search results',
          steps: [{ section: 'home', action: { do: 'open', url: '/' } }],
        },
      ],
    });
    await maps.saveSiteTool(SHOP, {
      name: 'search_catalog',
      description: 'Search the catalog',
      inputSchema: { type: 'object', properties: { q: { type: 'string' } } },
      code: 'return await (await fetch("/api/search?q=" + input.q)).json();',
    });
    maps.noteSiteToolRun(SHOP, 'search_catalog', false);
    await distill.distillAfterTurn('s1', [
      { origin: SHOP, sections: 1, workflows: 1, repeated: ['learned-abc'] },
    ]);
    const text = blockText();
    expect(text).toContain('search_catalog');
    expect(text).toMatch(/failed/i);
  });

  it('does nothing when no workflow repeated', async () => {
    const { distill } = await load();
    await distill.distillAfterTurn('s1', [{ origin: SHOP, sections: 2, workflows: 1 }]);
    await distill.distillAfterTurn('s1', []);
    expect(submitHiddenTurn).not.toHaveBeenCalled();
  });

  it('runs at most one hidden turn per finished turn', async () => {
    const { maps, distill } = await load();
    for (const origin of [SHOP, 'https://other.example']) {
      maps.saveLearned(origin, {
        workflows: [
          {
            id: 'learned-abc',
            title: 'Reach it',
            steps: [{ section: 'home', action: { do: 'open', url: '/' } }],
          },
        ],
      });
    }
    await distill.distillAfterTurn('s1', [
      { origin: SHOP, sections: 1, workflows: 1, repeated: ['learned-abc'] },
      { origin: 'https://other.example', sections: 1, workflows: 1, repeated: ['learned-abc'] },
    ]);
    expect(submitHiddenTurn).toHaveBeenCalledTimes(1);
  });

  describe('pointing the workflow at the tool it became', () => {
    const TOOL = {
      name: 'search_catalog',
      description: 'Searches the catalog and returns the top matches.',
      inputSchema: { type: 'object', properties: { q: { type: 'string' } } },
      code: "const r = await fetch('/api/search?q=' + input.q); return r.json();",
    };
    const WORKFLOW = {
      id: 'learned-abc',
      title: 'Reach Search results',
      steps: [
        { section: 'home', action: { do: 'open', url: '/' } },
        { action: { do: 'type', role: 'searchbox', name: 'Search', text: '{text}' } },
        { action: { do: 'click', role: 'button', name: 'Go' } },
      ],
    };
    const repeated = [{ origin: SHOP, sections: 1, workflows: 1, repeated: ['learned-abc'] }];

    it('links the workflow to the tool the hidden turn saved, so the map sends the agent to the tool', async () => {
      const { maps, distill } = await load();
      maps.saveLearned(SHOP, { workflows: [WORKFLOW] });
      submitHiddenTurn.mockImplementation(async () => {
        await maps.saveSiteTool(SHOP, TOOL);
        return { status: 'completed', text: '' };
      });
      await distill.distillAfterTurn('s1', repeated);
      expect(maps.mapFor(SHOP)!.workflows[0]['x-skink']?.tool).toBe('search_catalog');
      const text = maps.renderMap(SHOP, true)!;
      expect(text).toMatch(/your tool search_catalog does this in one call/i);
      // Before the steps, so the agent reads it first.
      expect(text.indexOf('search_catalog does this')).toBeLessThan(
        text.indexOf('click button "Go"')
      );

      // The link is kept with the map, and when the app learns the same steps again.
      maps.saveLearned(SHOP, { workflows: [WORKFLOW] });
      const reloaded = await load();
      expect(reloaded.maps.mapFor(SHOP)!.workflows[0]['x-skink']?.tool).toBe('search_catalog');
    });

    it('links nothing when the hidden turn saved nothing', async () => {
      const { maps, distill } = await load();
      maps.saveLearned(SHOP, { workflows: [WORKFLOW] });
      await distill.distillAfterTurn('s1', repeated);
      expect(maps.mapFor(SHOP)!.workflows[0]['x-skink']?.tool).toBeUndefined();
    });

    it("stops pointing at a tool once it's removed", async () => {
      const { maps, distill } = await load();
      maps.saveLearned(SHOP, { workflows: [WORKFLOW] });
      submitHiddenTurn.mockImplementation(async () => {
        await maps.saveSiteTool(SHOP, TOOL);
        return { status: 'completed', text: '' };
      });
      await distill.distillAfterTurn('s1', repeated);
      await maps.saveSiteTool(SHOP, { name: 'search_catalog', remove: true });
      expect(maps.renderMap(SHOP, true)!).not.toMatch(/search_catalog does this/);
    });
  });

  it('marks a workflow distilled only when its hidden turn completed', async () => {
    const { maps, distill } = await load();
    maps.saveLearned(SHOP, {
      workflows: [
        {
          id: 'learned-abc',
          title: 'Reach it',
          steps: [{ section: 'home', action: { do: 'open', url: '/' } }],
        },
      ],
    });
    const repeated = [{ origin: SHOP, sections: 1, workflows: 1, repeated: ['learned-abc'] }];
    submitHiddenTurn.mockResolvedValueOnce({ status: 'failed' });
    await distill.distillAfterTurn('s1', repeated);
    expect(maps.mapFor(SHOP)!.workflows[0]['x-skink']?.distilled).toBeUndefined();
    await distill.distillAfterTurn('s1', repeated);
    expect(maps.mapFor(SHOP)!.workflows[0]['x-skink']?.distilled).toBe(true);
  });

  it("doesn't link a tool the hidden turn fixed that was already there for something else", async () => {
    const { maps, distill } = await load();
    maps.saveLearned(SHOP, {
      workflows: [
        {
          id: 'learned-abc',
          title: 'Reach it',
          steps: [{ section: 'home', action: { do: 'open', url: '/' } }],
        },
      ],
    });
    const other = {
      name: 'order_status',
      description: 'Looks up an order.',
      inputSchema: { type: 'object', properties: { id: { type: 'string' } } },
      code: "return (await fetch('/api/orders/' + input.id)).json();",
    };
    await maps.saveSiteTool(SHOP, other);
    await new Promise((r) => setTimeout(r, 5));
    submitHiddenTurn.mockImplementation(async () => {
      await maps.saveSiteTool(SHOP, {
        ...other,
        code: "return (await fetch('/api/v2/orders/' + input.id)).json();",
      });
      return { status: 'completed', text: '' };
    });
    await distill.distillAfterTurn('s1', [
      { origin: SHOP, sections: 1, workflows: 1, repeated: ['learned-abc'] },
    ]);
    expect(maps.mapFor(SHOP)!.workflows[0]['x-skink']?.tool).toBeUndefined();
  });
});
