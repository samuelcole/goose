import { methods, type SessionInfo } from '@agentclientprotocol/sdk/unstable';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getAcpClient } from '../acpConnection';
import { SAVED_WEB_PANES_KEY } from '../savedWebPanes';
import { recordSearch, searchTrailFor } from '../searchTrail';
import {
  acpDeleteSession,
  acpGetSessionListItem,
  acpListSessions,
  acpLoadSession,
  acpNewSession,
  sessionInfoToSession,
} from '../sessions';

vi.mock('../acpConnection', () => ({
  getAcpClient: vi.fn(),
}));

function sessionInfo(overrides: Partial<SessionInfo> = {}): SessionInfo {
  return {
    sessionId: 'session-1',
    cwd: '/tmp',
    title: 'Scheduled session',
    updatedAt: '2026-01-01T00:00:00Z',
    _meta: {
      createdAt: '2026-01-01T00:00:00Z',
      messageCount: 0,
      sessionType: 'scheduled',
    },
    ...overrides,
  } as unknown as SessionInfo;
}

function newSessionClient() {
  const client = {
    connection: {
      agent: {
        request: vi.fn().mockResolvedValue({ sessionId: 'session-1' }),
      },
    },
    goose: {
      sessionInfo_unstable: vi.fn().mockResolvedValue({ session: sessionInfo() }),
    },
  };
  vi.mocked(getAcpClient).mockResolvedValue(
    client as unknown as Awaited<ReturnType<typeof getAcpClient>>
  );
  return client;
}

describe('ACP sessions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('preserves session type from ACP session info metadata', () => {
    const session = sessionInfoToSession(sessionInfo());

    expect(session.session_type).toBe('scheduled');
  });

  it('does not synthesize a title when ACP omits one', () => {
    const session = sessionInfoToSession(sessionInfo({ title: undefined }));

    expect(session.name).toBe('');
  });

  it('only requests acp session types when explicitly included', async () => {
    const client = {
      connection: {
        agent: {
          request: vi.fn().mockResolvedValue({ sessions: [] }),
        },
      },
    };
    vi.mocked(getAcpClient).mockResolvedValue(
      client as unknown as Awaited<ReturnType<typeof getAcpClient>>
    );

    await acpListSessions();
    expect(client.connection.agent.request).toHaveBeenLastCalledWith(methods.agent.session.list, {
      _meta: { types: ['user', 'scheduled'] },
    });

    await acpListSessions(undefined, { includeAcp: true });
    expect(client.connection.agent.request).toHaveBeenLastCalledWith(methods.agent.session.list, {
      _meta: { types: ['user', 'scheduled', 'acp'] },
    });
  });

  it('returns session info refreshed after loading the ACP session', async () => {
    const loadedSessionInfo = sessionInfo({
      _meta: {
        createdAt: '2026-01-01T00:00:00Z',
        messageCount: 0,
        providerId: 'anthropic',
        modelId: 'claude-sonnet-4-5',
      },
    });
    const client = {
      connection: {
        agent: {
          request: vi.fn().mockResolvedValue({}),
        },
      },
      goose: {
        sessionInfo_unstable: vi
          .fn()
          .mockResolvedValueOnce({ session: sessionInfo() })
          .mockResolvedValueOnce({ session: loadedSessionInfo }),
      },
    };
    vi.mocked(getAcpClient).mockResolvedValue(
      client as unknown as Awaited<ReturnType<typeof getAcpClient>>
    );

    const result = await acpLoadSession('session-1');

    expect(client.connection.agent.request).toHaveBeenCalledWith(methods.agent.session.load, {
      sessionId: 'session-1',
      cwd: '/tmp',
      mcpServers: [],
    });
    expect(client.goose.sessionInfo_unstable).toHaveBeenCalledTimes(2);
    expect(result.sessionInfo).toBe(loadedSessionInfo);
    expect(sessionInfoToSession(result.sessionInfo).provider_name).toBe('anthropic');
    expect(sessionInfoToSession(result.sessionInfo).model_config?.model_name).toBe(
      'claude-sonnet-4-5'
    );
  });

  describe("a chat's pages server across restarts", () => {
    const attach = vi.fn();

    function loadClient(sessionType: string) {
      const info = sessionInfo({
        _meta: { createdAt: '2026-01-01T00:00:00Z', messageCount: 3, sessionType },
      });
      const client = {
        connection: { agent: { request: vi.fn().mockResolvedValue({}) } },
        goose: { sessionInfo_unstable: vi.fn().mockResolvedValue({ session: info }) },
      };
      vi.mocked(getAcpClient).mockResolvedValue(
        client as unknown as Awaited<ReturnType<typeof getAcpClient>>
      );
      return client;
    }

    beforeEach(() => {
      attach.mockReset();
      Object.assign(window.electron, { pages: { attach } });
    });

    afterEach(() => {
      Reflect.deleteProperty(window.electron, 'pages');
    });

    // goose replaces a saved extension with a same-named one sent on load,
    // before it starts anything, so the last run's address is never tried.
    it("sends this run's pages server when loading a chat", async () => {
      attach.mockResolvedValue({ url: 'http://127.0.0.1:61000/pages/abc/mcp', token: 'tok' });
      const client = loadClient('user');

      await acpLoadSession('session-1');

      expect(attach).toHaveBeenCalledWith('session-1');
      expect(client.connection.agent.request).toHaveBeenCalledWith(methods.agent.session.load, {
        sessionId: 'session-1',
        cwd: '/tmp',
        mcpServers: [
          {
            type: 'http',
            name: 'pages',
            url: 'http://127.0.0.1:61000/pages/abc/mcp',
            headers: [{ name: 'Authorization', value: 'Bearer tok' }],
          },
        ],
      });
    });

    it('gives a subagent chat no pages server, as the chat view gives it none', async () => {
      const client = loadClient('sub_agent');

      await acpLoadSession('session-1');

      expect(attach).not.toHaveBeenCalled();
      expect(client.connection.agent.request).toHaveBeenCalledWith(
        methods.agent.session.load,
        expect.objectContaining({ mcpServers: [] })
      );
    });

    it('still loads the chat when the pages server cannot be reached', async () => {
      attach.mockRejectedValue(new Error('no pages server'));
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const client = loadClient('user');

      await acpLoadSession('session-1');

      expect(client.connection.agent.request).toHaveBeenCalledWith(
        methods.agent.session.load,
        expect.objectContaining({ mcpServers: [] })
      );
    });
  });

  it('sends an explicitly empty extension set as an empty list', async () => {
    const client = newSessionClient();

    await acpNewSession('/tmp', []);

    expect(client.connection.agent.request).toHaveBeenCalledWith(methods.agent.session.new, {
      cwd: '/tmp',
      mcpServers: [],
      _meta: {
        client: 'goose-desktop',
        enabledExtensions: [],
      },
    });
  });

  it('omits the extension key when the caller names no set', async () => {
    const client = newSessionClient();

    await acpNewSession('/tmp', undefined);

    expect(client.connection.agent.request).toHaveBeenCalledWith(methods.agent.session.new, {
      cwd: '/tmp',
      mcpServers: [],
      _meta: { client: 'goose-desktop' },
    });
  });

  it('carries the recipe parameter scope id in new-session metadata', async () => {
    const createdSessionInfo = sessionInfo();
    const client = {
      connection: {
        agent: {
          request: vi.fn().mockResolvedValue({ sessionId: 'session-1' }),
        },
      },
      goose: {
        sessionInfo_unstable: vi.fn().mockResolvedValue({ session: createdSessionInfo }),
      },
    };
    vi.mocked(getAcpClient).mockResolvedValue(
      client as unknown as Awaited<ReturnType<typeof getAcpClient>>
    );

    await acpNewSession('/tmp', undefined, {
      recipeDeeplink: 'goose://recipe?url=example',
      recipeParameterScopeId: 'scope-1',
      scheduledJobId: 'daily-recipe',
    });

    expect(client.connection.agent.request).toHaveBeenCalledWith(methods.agent.session.new, {
      cwd: '/tmp',
      mcpServers: [],
      _meta: {
        client: 'goose-desktop',
        recipeDeeplink: 'goose://recipe?url=example',
        recipeParameterScopeId: 'scope-1',
        scheduledJobId: 'daily-recipe',
      },
    });
  });

  it('returns a list item from ACP session info', async () => {
    const client = {
      goose: {
        sessionInfo_unstable: vi.fn().mockResolvedValue({
          session: sessionInfo({
            title: 'Subagent session',
            _meta: {
              createdAt: '2026-01-01T00:00:00Z',
              lastMessageAt: '2026-01-01T00:01:00Z',
              messageCount: 3,
              sessionType: 'sub_agent',
              providerId: 'anthropic',
              modelId: 'claude-sonnet-4-5',
            },
          }),
        }),
      },
    };
    vi.mocked(getAcpClient).mockResolvedValue(
      client as unknown as Awaited<ReturnType<typeof getAcpClient>>
    );

    const item = await acpGetSessionListItem('session-1');

    expect(client.goose.sessionInfo_unstable).toHaveBeenCalledWith({ sessionId: 'session-1' });
    expect(item).toMatchObject({
      id: 'session-1',
      name: 'Subagent session',
      workingDir: '/tmp',
      messageCount: 3,
      lastMessageAt: '2026-01-01T00:01:00Z',
      providerId: 'anthropic',
      modelId: 'claude-sonnet-4-5',
    });
  });

  it('forgets a deleted chat’s web page, and only that chat’s', async () => {
    const client = newSessionClient();
    localStorage.setItem(
      SAVED_WEB_PANES_KEY,
      JSON.stringify({ 'session-1': 'https://tale.fyi/', 'session-2': 'https://example.com/' })
    );

    await acpDeleteSession('session-1');

    expect(client.connection.agent.request).toHaveBeenCalledWith(methods.agent.session.delete, {
      sessionId: 'session-1',
    });
    expect(JSON.parse(localStorage.getItem(SAVED_WEB_PANES_KEY)!)).toEqual({
      'session-2': 'https://example.com/',
    });
  });

  it('forgets a deleted chat’s search trail, and only that chat’s', async () => {
    newSessionClient();
    const response = {
      object: 'search' as const,
      searchId: 's-1',
      results: [{ rank: 1, title: 'Tale', url: 'https://tale.fyi/', snippet: 'Books.' }],
    };
    recordSearch('session-1', { query: 'tale' }, response);
    recordSearch('session-2', { query: 'tale' }, response);

    await acpDeleteSession('session-1');

    expect(searchTrailFor('session-1')).toEqual({ searches: [], pages: [] });
    expect(searchTrailFor('session-2').searches).toHaveLength(1);
  });
});
