import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getAcpClient } from '../acpConnection';
import { acpLoadSession } from '../sessions';
import { siteServers } from '../siteServers';

vi.mock('../acpConnection', () => ({
  getAcpClient: vi.fn(),
}));

const RELAY = 'http://127.0.0.1:52011/site/0b7e6f43-9a1c-4d2e-8f50-6a7b8c9d0e1f/mcp';

function httpExtension(name: string, url: string) {
  return { type: 'mcp', server: { type: 'http', name, url, headers: [] } };
}

const staleSite = {
  extensionKey: 'site_shop_example',
  extension: httpExtension('site_shop.example', RELAY),
};

function loadClient({
  saved,
  extensionResults,
  listError,
}: {
  saved: unknown[];
  extensionResults: { name: string; success: boolean; error?: string }[];
  listError?: Error;
}) {
  const client = {
    connection: {
      agent: { request: vi.fn().mockResolvedValue({ _meta: { extensionResults } }) },
    },
    goose: {
      sessionInfo_unstable: vi.fn().mockResolvedValue({
        session: {
          sessionId: 'session-1',
          cwd: '/tmp',
          _meta: { sessionType: 'user', messageCount: 2 },
        },
      }),
      sessionExtensionsList_unstable: listError
        ? vi.fn().mockRejectedValue(listError)
        : vi.fn().mockResolvedValue({ extensions: saved }),
      sessionExtensionsRemove_unstable: vi.fn().mockResolvedValue({}),
    },
  };
  vi.mocked(getAcpClient).mockResolvedValue(
    client as unknown as Awaited<ReturnType<typeof getAcpClient>>
  );
  return client;
}

// A site's server is reached through a relay whose address lasts one run, and
// is attached only while the pane shows its site. After a restart the pane is
// empty, so a site server saved with the chat is the app's own leftover.
describe("a chat's site servers from an earlier run", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    siteServers.clear();
    Object.assign(window.electron, {
      pages: { attach: vi.fn().mockResolvedValue({ url: 'http://127.0.0.1:1/p', token: 't' }) },
    });
  });

  afterEach(() => {
    Reflect.deleteProperty(window.electron, 'pages');
  });

  it('removes a leftover site server and leaves its failure out of the load results', async () => {
    const client = loadClient({
      saved: [staleSite],
      extensionResults: [
        { name: 'developer', success: true },
        { name: 'site_shop.example', success: false, error: 'error sending request' },
      ],
    });

    const { meta } = await acpLoadSession('session-1');

    expect(client.goose.sessionExtensionsRemove_unstable).toHaveBeenCalledWith({
      sessionId: 'session-1',
      extensionKey: 'site_shop_example',
    });
    expect(meta.extensionResults).toEqual([{ name: 'developer', success: true }]);
  });

  it('keeps the site server this run attached to the chat', async () => {
    siteServers.set('session-1', {
      origin: 'https://shop.example',
      key: 'site_shop_example',
      url: 'https://shop.example/mcp',
      tools: null,
    });
    const client = loadClient({
      saved: [staleSite],
      extensionResults: [{ name: 'site_shop.example', success: true }],
    });

    const { meta } = await acpLoadSession('session-1');

    expect(client.goose.sessionExtensionsRemove_unstable).not.toHaveBeenCalled();
    expect(meta.extensionResults).toEqual([{ name: 'site_shop.example', success: true }]);
  });

  it("never touches an extension the app didn't add, whatever its name", async () => {
    const failure = { name: 'site_notes', success: false, error: 'connection refused' };
    const client = loadClient({
      saved: [
        {
          extensionKey: 'site_notes',
          extension: httpExtension('site_notes', 'https://notes.example/mcp'),
        },
      ],
      extensionResults: [failure],
    });

    const { meta } = await acpLoadSession('session-1');

    expect(client.goose.sessionExtensionsRemove_unstable).not.toHaveBeenCalled();
    expect(meta.extensionResults).toEqual([failure]);
  });

  it('still loads the chat when the saved extensions cannot be listed', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const failure = { name: 'site_shop.example', success: false, error: 'error sending request' };
    const client = loadClient({
      saved: [],
      extensionResults: [failure],
      listError: new Error('list failed'),
    });

    const { meta } = await acpLoadSession('session-1');

    expect(client.goose.sessionExtensionsRemove_unstable).not.toHaveBeenCalled();
    expect(meta.extensionResults).toEqual([failure]);
  });
});
