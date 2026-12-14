import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getAcpClient } from '../acpConnection';
import { acpLoadSession } from '../sessions';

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
  const isOpen = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    isOpen.mockReset().mockResolvedValue(false);
    Object.assign(window.electron, {
      pages: { attach: vi.fn().mockResolvedValue({ url: 'http://127.0.0.1:1/p', token: 't' }) },
      siteRelay: { isOpen },
    });
  });

  afterEach(() => {
    Reflect.deleteProperty(window.electron, 'pages');
    Reflect.deleteProperty(window.electron, 'siteRelay');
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

  // The same chat can be open in two windows, and only the main process knows
  // every relay that's open in this run.
  it('keeps a site server whose relay is open in this run, in any window', async () => {
    isOpen.mockImplementation(async (url: string) => url === RELAY);
    const client = loadClient({
      saved: [staleSite],
      extensionResults: [{ name: 'site_shop.example', success: true }],
    });

    const { meta } = await acpLoadSession('session-1');

    expect(isOpen).toHaveBeenCalledWith(RELAY);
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

  it("keeps telling the user about a leftover it couldn't remove, and only that one", async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const otherRelay = RELAY.replace('0b7e6f43', '1c8f7a54');
    const client = loadClient({
      saved: [
        staleSite,
        {
          extensionKey: 'site_news_example',
          extension: httpExtension('site_news.example', otherRelay),
        },
      ],
      extensionResults: [
        { name: 'site_shop.example', success: false, error: 'error sending request' },
        { name: 'site_news.example', success: false, error: 'error sending request' },
      ],
    });
    client.goose.sessionExtensionsRemove_unstable.mockImplementation(
      async ({ extensionKey }: { extensionKey: string }) => {
        if (extensionKey === 'site_shop_example') throw new Error('remove failed');
        return {};
      }
    );

    const { meta } = await acpLoadSession('session-1');

    expect(client.goose.sessionExtensionsRemove_unstable).toHaveBeenCalledTimes(2);
    expect(meta.extensionResults).toEqual([
      { name: 'site_shop.example', success: false, error: 'error sending request' },
    ]);
  });

  // goose rewrites the chat's whole extension list on each removal.
  it('removes leftovers one at a time', async () => {
    const otherRelay = RELAY.replace('0b7e6f43', '1c8f7a54');
    const client = loadClient({
      saved: [
        staleSite,
        {
          extensionKey: 'site_news_example',
          extension: httpExtension('site_news.example', otherRelay),
        },
      ],
      extensionResults: [],
    });
    let finishFirst!: () => void;
    client.goose.sessionExtensionsRemove_unstable
      .mockImplementationOnce(() => new Promise((resolve) => (finishFirst = () => resolve({}))))
      .mockResolvedValue({});

    const loading = acpLoadSession('session-1');
    await vi.waitFor(() =>
      expect(client.goose.sessionExtensionsRemove_unstable).toHaveBeenCalledTimes(1)
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(client.goose.sessionExtensionsRemove_unstable).toHaveBeenCalledTimes(1);
    finishFirst();
    await loading;

    expect(client.goose.sessionExtensionsRemove_unstable).toHaveBeenCalledTimes(2);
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
