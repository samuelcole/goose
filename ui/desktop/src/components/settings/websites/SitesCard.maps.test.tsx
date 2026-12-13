import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { IntlTestWrapper } from '../../../i18n/test-utils';
import { installFakeMapMemory } from '../../../acp/__tests__/fakeMapMemory';
// Tests reset modules and import these again. Loading them here, while the file is
// collected, keeps their first transform (slow on a busy machine) out of every test's
// time limit; later imports reuse it.
import '../../../acp/agentMaps';
import '../../../acp/siteReceipts';
import './SitesCard';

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
        'x-skink': { source: 'learned', at: 3, runs: 2 },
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
        text: 'Search is in the header.',
      },
      tools: [
        {
          name: 'find_orders',
          description: 'Lists your orders',
          method: 'GET',
          source: 'learned',
          at: 6,
        },
        {
          name: 'order_status',
          description: 'Reads the status of the order on the page',
          readsOnly: true,
          source: 'learned',
          at: 7,
        },
      ],
    },
  });
  const maps = await import('../../../acp/agentMaps');
  await maps.loadMaps();
  const { default: AgentMapsCard } = await import('./SitesCard');
  return { maps, fake, AgentMapsCard };
}

describe('SitesCard before any chat has loaded the maps', () => {
  it('keeps trying while the memory server is still starting', async () => {
    vi.resetModules();
    const fake = installFakeMapMemory();
    fake.maps.set(LIBRARY, {
      version: 1,
      sections: [
        { id: 'home', title: 'The Library', url: '/', 'x-skink': { source: 'learned', at: 1 } },
      ],
      workflows: [],
    });
    fake.memory.listMaps.mockResolvedValueOnce(null);
    const { default: AgentMapsCard } = await import('./SitesCard');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      renderCard(AgentMapsCard);
      await vi.waitFor(() => expect(fake.memory.listMaps).toHaveBeenCalledTimes(1));
      await vi.advanceTimersByTimeAsync(10_000);
      expect(fake.memory.listMaps.mock.calls.length).toBeGreaterThan(1);
    } finally {
      vi.useRealTimers();
    }
    expect(await screen.findByText('library.example')).toBeInTheDocument();
  });

  it('loads them itself, rather than saying memory is off', async () => {
    vi.resetModules();
    const fake = installFakeMapMemory();
    fake.maps.set(LIBRARY, {
      version: 1,
      sections: [
        { id: 'home', title: 'The Library', url: '/', 'x-skink': { source: 'learned', at: 1 } },
      ],
      workflows: [],
    });
    const { default: AgentMapsCard } = await import('./SitesCard');
    renderCard(AgentMapsCard);
    expect(await screen.findByText('library.example')).toBeInTheDocument();
    expect(screen.queryByText(/only while Skink's memory is on/)).not.toBeInTheDocument();
  });
});

function renderCard(AgentMapsCard: React.ComponentType) {
  return render(
    <IntlTestWrapper>
      <AgentMapsCard />
    </IntlTestWrapper>
  );
}

async function expandSite(nameMatch: RegExp) {
  fireEvent.click(screen.getByRole('button', { name: nameMatch }));
}

describe('SitesCard: what the agent keeps about a site', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('lists a learned map with provenance labels', async () => {
    const { AgentMapsCard } = await load();
    renderCard(AgentMapsCard);
    await expandSite(/^shop\.example/);
    const panel = screen.getByTestId(`agent-map-${SHOP}`);
    expect(panel.textContent).toContain('The Shop');
    expect(panel.textContent).toContain('Your orders');
    expect(panel.textContent).toMatch(/Learned.*signed in/s);
    expect(panel.textContent).toContain('Search is in the header.');
    expect(panel.textContent).toContain('find_orders');
  });

  it('shows a shared (imported) map as Shared', async () => {
    const { maps, AgentMapsCard } = await load();
    const json = maps.exportMap(SHOP, { omit: [] })!;
    maps.importMap(LIBRARY, json);
    renderCard(AgentMapsCard);
    await expandSite(/^library\.example/);
    const panel = screen.getByTestId(`agent-map-${LIBRARY}`);
    expect(panel.textContent).toContain('Shared');
    expect(panel.textContent).not.toContain('Learned');
  });

  it('shows a publisher guide read-only, and never lists it as a stored map', async () => {
    const { maps, AgentMapsCard } = await load();
    const NEWS = 'https://news.example';
    maps.setPublisherGuide(
      NEWS,
      maps.parseGuide(
        JSON.stringify({
          version: 1,
          sections: [{ id: 'front', title: 'Front page', url: '/' }],
          workflows: [],
        }),
        'publisher',
        NEWS
      )
    );
    expect(maps.mapOrigins()).not.toContain(NEWS);
    renderCard(AgentMapsCard);
    await expandSite(/^news\.example/);
    const panel = screen.getByTestId(`agent-map-${NEWS}`);
    expect(panel.textContent).toContain('Front page');
    expect(panel.textContent).toContain('own guide');
    // Read-only: no edit or delete control for the publisher's content.
    expect(screen.queryByRole('button', { name: /^(Edit|Delete) Front page$/ })).toBeNull();
    expect(
      screen.queryByRole('button', { name: /Delete everything about news\.example/ })
    ).toBeNull();
  });

  it('deletes one entry and one tool', async () => {
    const { maps, AgentMapsCard } = await load();
    renderCard(AgentMapsCard);
    await expandSite(/^shop\.example/);

    fireEvent.click(screen.getByRole('button', { name: 'Delete Your orders' }));
    expect(maps.mapFor(SHOP)!.sections.map((s) => s.id)).toEqual(['home']);

    fireEvent.click(screen.getByRole('button', { name: 'Delete find_orders' }));
    await waitFor(() =>
      expect(maps.siteToolsFor(SHOP).map((t) => t.name)).toEqual(['order_status'])
    );
  });

  it('says which tools read only, and so run without asking', async () => {
    const { AgentMapsCard } = await load();
    renderCard(AgentMapsCard);
    await expandSite(/^shop\.example/);
    expect(screen.getAllByText('Reads only, so it runs without asking')).toHaveLength(1);
    expect(
      screen.getByText('Reads only, so it runs without asking').closest('.rounded-md')!.textContent
    ).toContain('order_status');
  });

  it('shows a tool that runs without asking, and asks again once the user says so', async () => {
    const { AgentMapsCard } = await load();
    const toolGrants = await import('../../../acp/toolGrants');
    toolGrants.resetToolGrantsForTests();
    toolGrants.grantTool(SHOP, 'find_orders', 'r');
    renderCard(AgentMapsCard);
    await expandSite(/^shop\.example/);

    expect(screen.getByText('Runs without asking')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Ask again before running find_orders' }));
    expect(toolGrants.grantedTools(SHOP)).toEqual([]);
    expect(screen.queryByText('Runs without asking')).toBeNull();
  });

  it('edits a title, and shows the problem when the edit is refused', async () => {
    const { maps, AgentMapsCard } = await load();
    renderCard(AgentMapsCard);
    await expandSite(/^shop\.example/);

    fireEvent.click(screen.getByRole('button', { name: 'Edit The Shop' }));
    const titleInput = screen.getByLabelText('Title');
    fireEvent.change(titleInput, { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByText(/can't be empty/)).toBeTruthy();
    expect(maps.mapFor(SHOP)!.sections[0].title).toBe('The Shop');

    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Shop home' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(maps.mapFor(SHOP)!.sections[0].title).toBe('Shop home');
  });

  it('export review omits an unchecked entry and flags a signed-in one', async () => {
    const { AgentMapsCard } = await load();
    const createObjectURLSpy = vi.spyOn(URL, 'createObjectURL').mockImplementation(() => 'blob:x');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    renderCard(AgentMapsCard);
    await expandSite(/^shop\.example/);
    fireEvent.click(screen.getByRole('button', { name: 'Export' }));

    const ordersCheckbox = screen.getByRole('checkbox', { name: 'Your orders' });
    expect((ordersCheckbox as HTMLInputElement).checked).toBe(true);
    const ordersItem = ordersCheckbox.closest('li')!;
    expect(ordersItem.textContent).toContain('Learned while you were signed in');

    fireEvent.click(screen.getByRole('checkbox', { name: 'Reach Your orders' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save file' }));

    expect(createObjectURLSpy).toHaveBeenCalled();
    const blob = createObjectURLSpy.mock.calls[0][0] as Blob;
    const text = await blob.text();
    const exported = JSON.parse(text);
    expect(exported.workflows.map((w: { id: string }) => w.id)).toEqual(['shared-search']);
    expect(exported.sections.map((s: { id: string }) => s.id)).toEqual(['home', 'orders']);
  });

  it('imports a file and marks its entries Shared', async () => {
    const { maps, AgentMapsCard } = await load();
    const json = maps.exportMap(SHOP, { omit: [] })!;
    const file = new File([json], 'shop-agent-map.json', { type: 'application/json' });
    Object.defineProperty(file, 'text', { value: vi.fn().mockResolvedValue(json) });

    renderCard(AgentMapsCard);
    await expandSite(/^shop\.example/);
    fireEvent.change(screen.getByLabelText('Import a map for shop.example'), {
      target: { files: [file] },
    });

    const originInput = await screen.findByLabelText('Site address');
    expect((originInput as HTMLInputElement).value).toBe(SHOP);
    fireEvent.change(originInput, { target: { value: 'https://other.example' } });
    const importPanel = screen.getByTestId(`agent-map-import-${SHOP}`);
    fireEvent.click(within(importPanel).getByRole('button', { name: 'Import' }));

    await waitFor(() => expect(maps.mapFor('https://other.example')).toBeTruthy());
    expect(
      maps
        .mapFor('https://other.example')!
        .sections.every((s) => s['x-skink']?.source === 'community')
    ).toBe(true);
  });
});

describe('SitesCard: one entry per site', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('lists a site once, with what it received and what the agent keeps under it', async () => {
    const { AgentMapsCard } = await load();
    const receipts = await import('../../../acp/siteReceipts');
    receipts.recordReceipt({
      id: 'r1',
      origin: SHOP,
      sessionId: 's1',
      kind: 'visit',
      tool: 'webpane_open',
      exposedName: 'webpane_open',
      received: { url: `${SHOP}/orders` },
    });
    renderCard(AgentMapsCard);
    expect(screen.getAllByRole('button', { name: /^shop\.example/ })).toHaveLength(1);
    await expandSite(/^shop\.example/);
    expect(screen.getByTestId(`site-history-${SHOP}`).textContent).toContain(`${SHOP}/orders`);
    expect(screen.getByTestId(`agent-map-${SHOP}`).textContent).toContain('Your orders');
  });

  it("clearing a site's activity keeps its map, and deleting its map keeps its activity", async () => {
    const { AgentMapsCard, maps } = await load();
    const receipts = await import('../../../acp/siteReceipts');
    receipts.recordReceipt({
      id: 'r1',
      origin: SHOP,
      sessionId: 's1',
      kind: 'visit',
      tool: 'webpane_open',
      exposedName: 'webpane_open',
      received: { url: `${SHOP}/` },
    });
    renderCard(AgentMapsCard);
    await expandSite(/^shop\.example/);
    fireEvent.click(screen.getByRole('button', { name: /clear shop\.example/i }));
    expect(receipts.receiptOrigins()).toEqual([]);
    expect(maps.mapFor(SHOP)).toBeDefined();
    expect(screen.getByRole('button', { name: /^shop\.example/ })).toBeInTheDocument();
  });

  it('keeps an open import in place when the site loses its last activity', async () => {
    vi.resetModules();
    installFakeMapMemory();
    const receipts = await import('../../../acp/siteReceipts');
    receipts.recordReceipt({
      id: 'r1',
      origin: LIBRARY,
      sessionId: 's1',
      kind: 'visit',
      tool: 'webpane_open',
      exposedName: 'webpane_open',
      received: { url: `${LIBRARY}/` },
    });
    const { default: SitesCard } = await import('./SitesCard');
    renderCard(SitesCard);
    await expandSite(/^library\.example/);
    const json = JSON.stringify({ origin: LIBRARY, version: 1, sections: [], workflows: [] });
    const file = new File([json], 'map.json', { type: 'application/json' });
    Object.defineProperty(file, 'text', { value: vi.fn().mockResolvedValue(json) });
    fireEvent.change(screen.getByLabelText('Import a map for library.example'), {
      target: { files: [file] },
    });
    await screen.findByTestId(`agent-map-import-${LIBRARY}`);
    fireEvent.click(screen.getByRole('button', { name: /clear library\.example/i }));
    expect(receipts.receiptOrigins()).toEqual([]);
    expect(screen.getByTestId(`agent-map-import-${LIBRARY}`)).toBeInTheDocument();
  });

  it('deletes what the agent keeps after confirming, leaving the activity', async () => {
    const { AgentMapsCard, maps } = await load();
    const receipts = await import('../../../acp/siteReceipts');
    receipts.recordReceipt({
      id: 'r1',
      origin: SHOP,
      sessionId: 's1',
      kind: 'visit',
      tool: 'webpane_open',
      exposedName: 'webpane_open',
      received: { url: `${SHOP}/` },
    });
    renderCard(AgentMapsCard);
    await expandSite(/^shop\.example/);
    fireEvent.click(
      screen.getByRole('button', { name: 'Delete what your agent keeps about shop.example' })
    );
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(
      within(dialog).getByRole('button', {
        name: 'Delete what your agent keeps about shop.example',
      })
    );
    await waitFor(() => expect(maps.mapFor(SHOP)).toBeUndefined());
    expect(receipts.receiptOrigins()).toEqual([SHOP]);
    expect(screen.getByTestId(`site-history-${SHOP}`)).toBeInTheDocument();
  });

  it('keeps the entry open after deleting the map of a site with no activity, until closed', async () => {
    const { AgentMapsCard, maps } = await load();
    renderCard(AgentMapsCard);
    await expandSite(/^shop\.example/);
    fireEvent.click(
      screen.getByRole('button', { name: 'Delete what your agent keeps about shop.example' })
    );
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(
      within(dialog).getByRole('button', {
        name: 'Delete what your agent keeps about shop.example',
      })
    );
    await waitFor(() => expect(maps.mapFor(SHOP)).toBeUndefined());
    expect(screen.getByRole('button', { name: /^shop\.example/ })).toBeInTheDocument();
    await expandSite(/^shop\.example/);
    expect(screen.queryByRole('button', { name: /^shop\.example/ })).toBeNull();
  });
});
