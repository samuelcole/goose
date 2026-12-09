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
});
