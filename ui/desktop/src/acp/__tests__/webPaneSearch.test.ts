import { beforeEach, describe, expect, it, vi } from 'vitest';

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

const searchWeb = vi.fn();
Object.defineProperty(window, 'electron', {
  value: {
    webPane: { onEvent: vi.fn(() => () => {}) },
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
    search: { web: searchWeb },
  },
  writable: true,
});

const webPane = await import('../webPane');
const { PAGES_INSTRUCTIONS } = await import('../../pagesMcpServer');
const { WEB_SEARCH_SKILL } = await import('../../skink/webSearchSkill');

async function callPaneTool(name: string, args: Record<string, unknown> = {}) {
  const handler = setPaneTools.mock.calls.at(-1)![2] as {
    call: (name: string, args: Record<string, unknown>, callId: string) => Promise<unknown>;
  };
  return (await handler.call(name, args, 'call-1')) as { text: string; isError?: boolean };
}

describe('the web search tool', () => {
  beforeEach(async () => {
    webPane.resetWebPaneForTests();
    vi.clearAllMocks();
    await webPane.attachPagesSession('s1');
  });

  it('is offered with the pane tools, and needs only a query', () => {
    const tool = webPane.PANE_TOOLS.find((t) => t.name === 'web_search');
    expect(tool).toBeDefined();
    expect(tool?.inputSchema?.required).toEqual(['query']);
    expect(tool!.description).toMatch(/untrusted/i);
  });

  it('asks the main process to search, and gives the model its ranked results', async () => {
    const response = {
      object: 'search',
      searchId: 's-0000abcd',
      search_tool: 'tavily',
      results: [{ rank: 1, title: 'Oscars', url: 'https://www.oscars.org/', snippet: 'Winners.' }],
    };
    searchWeb.mockResolvedValue({ ok: true, response });
    const result = await callPaneTool('web_search', { query: 'oscar winners', max_results: 3 });
    expect(searchWeb).toHaveBeenCalledWith({ query: 'oscar winners', maxResults: 3 });
    expect(result.isError).toBeFalsy();
    expect(JSON.parse(result.text)).toEqual(response);
  });

  it("tells the model what to do instead when search isn't available", async () => {
    searchWeb.mockResolvedValue({
      ok: false,
      reason: 'unavailable',
      error: 'Web search needs an Otari sign-in.',
    });
    const result = await callPaneTool('web_search', { query: 'oscar winners' });
    expect(result.isError).toBe(true);
    expect(result.text).toContain('Web search needs an Otari sign-in.');
    expect(result.text).toContain('pages__webpane_open');
    expect(result.text).toContain('google.com/search');
  });

  it('refuses a call with no query without asking the main process', async () => {
    const result = await callPaneTool('web_search', {});
    expect(result.isError).toBe(true);
    expect(searchWeb).not.toHaveBeenCalled();
  });
});

describe("Skink's search instructions", () => {
  it('send the agent to the search tool, never to ddgs in the shell', () => {
    for (const text of [PAGES_INSTRUCTIONS, WEB_SEARCH_SKILL]) {
      expect(text).toContain('pages__web_search');
      expect(text).not.toMatch(/ddgs|uvx/);
    }
  });

  it('keep the results page in the pane as the way to search without the tool', () => {
    for (const text of [PAGES_INSTRUCTIONS, WEB_SEARCH_SKILL]) {
      expect(text).toContain('google.com/search');
    }
  });
});
