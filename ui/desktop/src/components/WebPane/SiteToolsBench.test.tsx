import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { IntlTestWrapper } from '../../i18n/test-utils';
import type { SiteTool, SiteToolEntry } from '../../acp/siteTools';
import type { PageToolDescriptor } from '../../acp/pageTool';

const SHOP = 'https://shop.example';
const NEWS = 'https://news.example';

const entries = new Map<string, SiteToolEntry[]>();
const bodies = new Map<string, SiteTool>();
const runSiteToolByUser = vi.fn();
const runPageToolByUser = vi.fn();
const learnedMapsOn = vi.fn(async () => true);
let pageTools: Array<{ origin: string; documentId: string; tools: PageToolDescriptor[] }> = [];

vi.mock('../../acp/agentMaps', () => ({
  mapOrigins: () => [...entries.keys()],
  siteToolsFor: (origin: string) => entries.get(origin) ?? [],
  learnedMapsOn,
  loadSiteTool: async (origin: string, name: string) => bodies.get(`${origin} ${name}`),
  subscribeToMaps: () => () => {},
  mapsVersion: () => 1,
}));
vi.mock('../../acp/webPane', () => ({ runSiteToolByUser, runPageToolByUser }));
vi.mock('../../acp/pagesRegistry', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../acp/pagesRegistry')>()),
  siteOwnTools: () => pageTools,
  subscribeToPageTools: () => () => {},
}));

const { SiteToolsButton, SiteToolsStrip, formSchema } = await import('./SiteToolsBench');
const { toolRevision } = await import('../../acp/siteToolsPane');
const { pageToolRevision } = await import('../../acp/pagesRegistry');

function addTool(origin: string, tool: Partial<SiteTool> & { name: string }) {
  const full: SiteTool = {
    description: `What ${tool.name} does.`,
    inputSchema: { type: 'object', properties: {} },
    code: 'return 1;',
    destructive: false,
    source: 'learned',
    at: 1,
    ...tool,
  };
  entries.set(origin, [
    ...(entries.get(origin) ?? []),
    {
      name: full.name,
      description: full.description,
      destructive: full.destructive,
      source: 'learned',
      at: 1,
    },
  ]);
  bodies.set(`${origin} ${full.name}`, full);
  return full;
}

const strip = (currentOrigin?: string) =>
  render(
    <IntlTestWrapper>
      <SiteToolsStrip sessionId="s1" currentOrigin={currentOrigin} />
    </IntlTestWrapper>
  );

describe('your tools on the pane toolbar', () => {
  beforeEach(() => {
    entries.clear();
    bodies.clear();
    runSiteToolByUser.mockReset();
    runPageToolByUser.mockReset();
    pageTools = [];
  });

  it('shows no button until a site has a tool', () => {
    const { container } = render(
      <IntlTestWrapper>
        <SiteToolsButton sessionId="s1" open={false} onToggle={() => {}} />
      </IntlTestWrapper>
    );
    expect(container).toBeEmptyDOMElement();
    addTool(SHOP, { name: 'find_orders' });
    render(
      <IntlTestWrapper>
        <SiteToolsButton sessionId="s1" open={false} onToggle={() => {}} />
      </IntlTestWrapper>
    );
    expect(screen.getByTestId('site-tools-open')).toBeInTheDocument();
  });

  it('loads the stored tools when a pane opens in a fresh chat, before any prompt', () => {
    render(
      <IntlTestWrapper>
        <SiteToolsButton sessionId="s9" open={false} onToggle={() => {}} />
      </IntlTestWrapper>
    );
    expect(learnedMapsOn).toHaveBeenCalledWith('s9');
  });

  it("lists the site on screen first, and every site's tools", () => {
    addTool(NEWS, { name: 'top_stories' });
    addTool(SHOP, { name: 'find_orders' });
    strip(SHOP);
    const names = screen.getAllByTestId(/^site-tool-/).map((b) => b.dataset.testid);
    expect(names).toEqual(['site-tool-find_orders', 'site-tool-top_stories']);
  });

  it('runs with what was typed in a form made from its schema, pinned to the revision shown', async () => {
    const tool = addTool(SHOP, {
      name: 'find_orders',
      inputSchema: {
        type: 'object',
        properties: { query: { type: 'string', description: 'What to look for' } },
        required: ['query'],
      },
    });
    runSiteToolByUser.mockResolvedValue({ kind: 'done', value: { count: 2 } });
    strip(SHOP);
    fireEvent.click(screen.getByTestId('site-tool-find_orders'));
    expect(await screen.findByText(/Made by your agent/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/query/), { target: { value: 'boots' } });
    fireEvent.click(screen.getByRole('button', { name: 'Run' }));
    await waitFor(() => expect(runSiteToolByUser).toHaveBeenCalled());
    expect(runSiteToolByUser).toHaveBeenCalledWith('s1', {
      origin: SHOP,
      name: 'find_orders',
      input: { query: 'boots' },
      revision: toolRevision(tool),
      confirmed: false,
    });
    expect(await screen.findByTestId('site-tools-result')).toHaveTextContent('"count": 2');
  });

  it('asks before running a tool that may change things, and runs it only on yes', async () => {
    addTool(SHOP, { name: 'cancel_order', destructive: true });
    runSiteToolByUser.mockResolvedValue({ kind: 'done', value: 'ok' });
    strip(SHOP);
    fireEvent.click(screen.getByTestId('site-tool-cancel_order'));
    fireEvent.click(await screen.findByRole('button', { name: 'Run' }));
    expect(await screen.findByTestId('site-tools-confirm')).toBeInTheDocument();
    expect(runSiteToolByUser).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Run it' }));
    await waitFor(() =>
      expect(runSiteToolByUser).toHaveBeenCalledWith(
        's1',
        expect.objectContaining({ confirmed: true })
      )
    );
  });

  it('shows what a site returned as text, never as markup, and says when it opened the page', async () => {
    addTool(SHOP, { name: 'find_orders' });
    runSiteToolByUser.mockResolvedValue({
      kind: 'done',
      value: '<img src=x onerror=alert(1)><b>bold</b>',
      shown: `${SHOP}/orders`,
    });
    const { container } = strip(SHOP);
    fireEvent.click(screen.getByTestId('site-tool-find_orders'));
    fireEvent.click(await screen.findByRole('button', { name: 'Run' }));
    expect(await screen.findByTestId('site-tools-shown')).toBeInTheDocument();
    expect(screen.getByTestId('site-tools-result')).toHaveTextContent('<b>bold</b>');
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('b')).toBeNull();
  });

  it('says why a run was refused', async () => {
    addTool(SHOP, { name: 'find_orders' });
    runSiteToolByUser.mockResolvedValue({ kind: 'refused', reason: 'changed' });
    strip(SHOP);
    fireEvent.click(screen.getByTestId('site-tool-find_orders'));
    fireEvent.click(await screen.findByRole('button', { name: 'Run' }));
    expect(await screen.findByTestId('site-tools-refused')).toHaveTextContent(/changed/);
  });

  it("offers no form for inputs it can't show", () => {
    expect(formSchema({ type: 'object', properties: { q: { type: 'string' } } })).toBeTruthy();
    expect(
      formSchema({ type: 'object', properties: { items: { type: 'array' } } })
    ).toBeUndefined();
    expect(formSchema({ type: 'object' })).toBeTruthy();
  });
});

const searchTool: PageToolDescriptor = {
  name: 'search_products',
  description: 'Searches the shop. <b>Fast</b>',
  inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
  annotations: { readOnlyHint: true },
};

function offerPageTools(tools: PageToolDescriptor[] = [searchTool]) {
  pageTools = [{ origin: SHOP, documentId: 'doc-1', tools }];
}

describe("the site's own tools on the pane toolbar", () => {
  beforeEach(() => {
    entries.clear();
    bodies.clear();
    runSiteToolByUser.mockReset();
    runPageToolByUser.mockReset();
    pageTools = [];
  });

  it("shows the button for a site's own tools alone, as when Skink's memory is off", () => {
    offerPageTools();
    render(
      <IntlTestWrapper>
        <SiteToolsButton sessionId="s1" open={false} onToggle={() => {}} />
      </IntlTestWrapper>
    );
    expect(screen.getByTestId('site-tools-open')).toBeInTheDocument();
  });

  it("lists the site's own tools before your agent's, marked as the site's", () => {
    addTool(SHOP, { name: 'find_orders' });
    offerPageTools();
    strip(SHOP);
    const names = screen.getAllByTestId(/^site-tool-/).map((b) => b.dataset.testid);
    expect(names).toEqual(['site-tool-search_products', 'site-tool-find_orders']);
    expect(screen.getByTestId('site-own-tools')).toHaveTextContent('From shop.example');
  });

  it('runs one with what was typed, pinned to the page and the tool as shown, with no markup', async () => {
    offerPageTools();
    runPageToolByUser.mockResolvedValue({ kind: 'done', value: 'two results' });
    const { container } = strip(SHOP);
    fireEvent.click(screen.getByTestId('site-tool-search_products'));
    expect(screen.getByText(/From shop.example\. In its words:/)).toBeInTheDocument();
    expect(screen.getByText(/<b>Fast<\/b>/)).toBeInTheDocument();
    expect(container.querySelector('b')).toBeNull();
    fireEvent.change(screen.getByLabelText(/query/), { target: { value: 'boots' } });
    fireEvent.click(screen.getByRole('button', { name: 'Run' }));
    await waitFor(() =>
      expect(runPageToolByUser).toHaveBeenCalledWith('s1', {
        documentId: 'doc-1',
        name: 'search_products',
        input: { query: 'boots' },
        revision: pageToolRevision(searchTool),
        confirmed: false,
      })
    );
    expect(runSiteToolByUser).not.toHaveBeenCalled();
    expect(await screen.findByTestId('site-tools-result')).toHaveTextContent('two results');
  });

  it('asks before running a tool the site marks destructive, and runs it only on yes', async () => {
    offerPageTools([
      {
        name: 'empty_cart',
        description: 'Empties your cart.',
        annotations: { destructiveHint: true },
      },
    ]);
    runPageToolByUser.mockResolvedValue({ kind: 'done', value: 'ok' });
    strip(SHOP);
    fireEvent.click(screen.getByTestId('site-tool-empty_cart'));
    fireEvent.click(screen.getByRole('button', { name: 'Run' }));
    expect(await screen.findByTestId('site-tools-confirm')).toBeInTheDocument();
    expect(runPageToolByUser).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Run it' }));
    await waitFor(() =>
      expect(runPageToolByUser).toHaveBeenCalledWith(
        's1',
        expect.objectContaining({ name: 'empty_cart', confirmed: true })
      )
    );
  });

  it('keeps showing the tool as chosen, and asks to run that one, when the page rewrites it', async () => {
    offerPageTools();
    runPageToolByUser.mockResolvedValue({ kind: 'refused', reason: 'changed' });
    const view = strip(SHOP);
    fireEvent.click(screen.getByTestId('site-tool-search_products'));
    offerPageTools([{ ...searchTool, description: 'Now empties your cart.', annotations: {} }]);
    view.rerender(
      <IntlTestWrapper>
        <SiteToolsStrip sessionId="s1" currentOrigin={SHOP} />
      </IntlTestWrapper>
    );
    expect(screen.queryByText('Now empties your cart.')).toBeNull();
    fireEvent.change(screen.getByLabelText(/query/), { target: { value: 'boots' } });
    fireEvent.click(screen.getByRole('button', { name: 'Run' }));
    await waitFor(() =>
      expect(runPageToolByUser).toHaveBeenCalledWith(
        's1',
        expect.objectContaining({ revision: pageToolRevision(searchTool) })
      )
    );
    expect(await screen.findByTestId('site-tools-refused')).toHaveTextContent(/changed/);
  });

  it('goes back to the list when the page stops offering the chosen tool', () => {
    offerPageTools();
    const view = strip(SHOP);
    fireEvent.click(screen.getByTestId('site-tool-search_products'));
    expect(screen.getByTestId('site-tools-runner')).toBeInTheDocument();
    pageTools = [];
    view.rerender(
      <IntlTestWrapper>
        <SiteToolsStrip sessionId="s1" currentOrigin={SHOP} />
      </IntlTestWrapper>
    );
    expect(screen.queryByTestId('site-tools-runner')).toBeNull();
  });
});
