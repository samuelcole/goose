import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createUserMessage } from '../../types/message';
import type { ObservedAction } from '../../webPaneObserve';
import { installFakeMapMemory } from './fakeMapMemory';

async function load(backend: 'milamem' | 'off' = 'milamem') {
  vi.resetModules();
  installFakeMapMemory(backend);
  const maps = await import('../agentMaps');
  const induction = await import('../mapInduction');
  await maps.loadMaps();
  return { maps, induction };
}

const SHOP = 'https://shop.example';
let clock = 1_000_000;
const at = (ms = 400) => (clock += ms);

// The user searching the shop by hand: they open its home page, type a title
// in the search box and press Go, then pick the top result.
function searchByHand(title: string): ObservedAction[] {
  clock += 60_000;
  return [
    { kind: 'navigate', by: 'user', at: at(), url: `${SHOP}/`, title: 'The Shop' },
    {
      kind: 'submit',
      by: 'user',
      at: at(5_000),
      url: `${SHOP}/`,
      title: 'The Shop',
      label: 'Go',
      submitter: { label: 'Go', role: 'button' },
      fields: [{ label: 'Search books', value: title, role: 'searchbox' }],
    },
    {
      kind: 'navigate',
      by: 'user',
      at: at(),
      url: `${SHOP}/search`,
      title: `Results for ${title}`,
    },
    {
      kind: 'click',
      by: 'user',
      at: at(3_000),
      url: `${SHOP}/search`,
      title: `Results for ${title}`,
      label: `${title} by Someone`,
      role: 'link',
    },
    { kind: 'navigate', by: 'user', at: at(), url: `${SHOP}/books/1`, title },
  ];
}

describe("learning how a site works from the user's own browsing", () => {
  beforeEach(() => localStorage.clear());

  it('turns a task done by hand into the same workflow the agent would learn, keeping typed text only as {text}', async () => {
    const { maps, induction } = await load();
    expect(await induction.learnMapsFromBrowsing('s1', searchByHand('Dracula'))).toEqual([
      { origin: SHOP, sections: 1, workflows: 1 },
    ]);
    const map = maps.mapFor(SHOP)!;
    expect(map.workflows[0].steps.map((s) => s['x-skink']?.action)).toEqual([
      { do: 'open', url: '/' },
      { do: 'type', role: 'searchbox', name: 'Search books', text: '{text}' },
      { do: 'click', role: 'button', name: 'Go' },
      { do: 'click', role: 'link', name: '{link}' },
    ]);
    expect(JSON.stringify(map)).not.toMatch(/dracula/i);
    expect(map.workflows[0]['x-skink']?.browsed).toBe(true);
    expect(maps.renderMap(SHOP, true)).toMatch(/from the user's own browsing/);
  });

  it("counts the user's run and the agent's run of the same steps as one workflow, so the second is a repeat", async () => {
    const { induction } = await load();
    induction.startMapTurn('s1', createUserMessage('Find Emma on the shop'));
    induction.traceOpen('s1', `${SHOP}/`, 'The Shop', 200);
    induction.traceAction('s1', SHOP, {
      do: 'type',
      role: 'searchbox',
      name: 'Search books',
      text: 'Emma',
    });
    induction.traceAction('s1', SHOP, { do: 'click', role: 'button', name: 'Go' });
    induction.traceAction('s1', SHOP, { do: 'click', role: 'link', name: 'Emma by Jane Austen' });
    const [byAgent] = await induction.learnMapsAfterTurn('s1');
    expect(byAgent.repeated).toBeUndefined();

    const [byHand] = await induction.learnMapsFromBrowsing('s1', searchByHand('Dracula'));
    expect(byHand.repeated).toHaveLength(1);
  });

  it("doesn't learn the submit button twice when clicking it, or pressing Enter, fires a click before the submit", async () => {
    const { maps, induction } = await load();
    const [home, submit, ...rest] = searchByHand('Dracula');
    const pressedGo: ObservedAction = {
      kind: 'click',
      by: 'user',
      at: submit.at - 5,
      url: submit.url,
      title: submit.title,
      label: 'Go',
      role: 'button',
    };
    await induction.learnMapsFromBrowsing('s1', [home, pressedGo, submit, ...rest]);
    expect(maps.mapFor(SHOP)!.workflows[0].steps.map((s) => s['x-skink']?.action)).toEqual([
      { do: 'open', url: '/' },
      { do: 'type', role: 'searchbox', name: 'Search books', text: '{text}' },
      { do: 'click', role: 'button', name: 'Go' },
      { do: 'click', role: 'link', name: '{link}' },
    ]);
  });

  it('matches a step the agent took under a heading to the same step done by hand', async () => {
    const { induction } = await load();
    induction.startMapTurn('s1', createUserMessage('Find Emma on the shop'));
    induction.traceOpen('s1', `${SHOP}/`, 'The Shop', 200);
    induction.traceAction('s1', SHOP, {
      do: 'type',
      role: 'searchbox',
      name: 'Search books',
      under: 'Search',
      text: 'Emma',
    });
    induction.traceAction('s1', SHOP, { do: 'click', role: 'button', name: 'Go', under: 'Search' });
    induction.traceAction('s1', SHOP, { do: 'click', role: 'link', name: 'Emma by Jane Austen' });
    await induction.learnMapsAfterTurn('s1');

    const [byHand] = await induction.learnMapsFromBrowsing('s1', searchByHand('Dracula'));
    expect(byHand.repeated).toHaveLength(1);
  });

  it("learns the steps the user took over, from the page they were on, and not the agent's", async () => {
    const { maps, induction } = await load();
    clock += 60_000;
    const takeover: ObservedAction[] = [
      { kind: 'navigate', by: 'agent', at: at(), url: `${SHOP}/search`, title: 'Results' },
      {
        kind: 'click',
        by: 'agent',
        at: at(),
        url: `${SHOP}/search`,
        title: 'Results',
        label: 'Sort',
        role: 'button',
      },
      {
        kind: 'click',
        by: 'user',
        at: at(4_000),
        url: `${SHOP}/search`,
        title: 'Results',
        label: 'Filters',
        role: 'button',
      },
      {
        kind: 'choose',
        by: 'user',
        at: at(2_000),
        url: `${SHOP}/search`,
        title: 'Results',
        label: 'Free to read',
        fields: [{ label: 'Free to read', value: 'Free to read: checked', role: 'checkbox' }],
      },
    ];
    await induction.learnMapsFromBrowsing('s1', takeover);
    expect(maps.mapFor(SHOP)!.workflows[0].steps.map((s) => s['x-skink']?.action)).toEqual([
      { do: 'open', url: '/search' },
      { do: 'click', role: 'button', name: 'Filters' },
      { do: 'click', role: 'checkbox', name: 'Free to read' },
    ]);
  });

  it('asks main whether the site looks signed in, and marks what it learns if so', async () => {
    const { maps, induction } = await load();
    const signedIn = vi.fn(async (_origin: string) => true);
    (window as unknown as { electron: Record<string, unknown> }).electron.webPane = { signedIn };
    await induction.learnMapsFromBrowsing('s1', searchByHand('Dracula'));
    expect(signedIn).toHaveBeenCalledWith(SHOP);
    expect(maps.mapFor(SHOP)!.workflows[0]['x-skink']?.signedIn).toBe(true);
    delete (window as unknown as { electron: Record<string, unknown> }).electron.webPane;
  });

  it('learns nothing while memory is off', async () => {
    const { maps, induction } = await load('off');
    expect(await induction.learnMapsFromBrowsing('s1', searchByHand('Dracula'))).toEqual([]);
    expect(maps.mapFor(SHOP)).toBeUndefined();
  });

  it('never learns a secret field, even as a placeholder', async () => {
    const { maps, induction } = await load();
    clock += 60_000;
    await induction.learnMapsFromBrowsing('s1', [
      { kind: 'navigate', by: 'user', at: at(), url: `${SHOP}/login`, title: 'Sign in' },
      {
        kind: 'submit',
        by: 'user',
        at: at(),
        url: `${SHOP}/login`,
        title: 'Sign in',
        submitter: { label: 'Sign in', role: 'button' },
        fields: [
          { label: 'Email', value: 'me@example.com', role: 'textbox' },
          { label: 'Password', value: '', secret: true },
        ],
      },
    ]);
    const map = JSON.stringify(maps.mapFor(SHOP));
    expect(map).not.toMatch(/Password/);
    expect(map).not.toMatch(/me@example\.com/);
  });
});
