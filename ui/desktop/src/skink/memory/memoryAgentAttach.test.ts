import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MemoryBridge, MemorySettings } from './types';
import { resetMemoryBridgeForTests } from './memoryBridge';

// A small fake store, so a sync that runs after an earlier add or remove has
// actually completed sees its effect, the way a real ACP session would.
let fakeExtensions: {
  type: 'streamable_http';
  name: string;
  uri: string;
  headers?: Record<string, string>;
  extensionKey: string;
}[] = [];
const addSessionExtension = vi.fn(
  async (
    _sessionId: string,
    config: { name: string; uri: string; headers?: Record<string, string> }
  ) => {
    fakeExtensions.push({
      type: 'streamable_http',
      name: config.name,
      uri: config.uri,
      headers: config.headers,
      extensionKey: `${config.name}-key`,
    });
  }
);
const removeSessionExtension = vi.fn(async (_sessionId: string, extensionKey: string) => {
  fakeExtensions = fakeExtensions.filter((ext) => ext.extensionKey !== extensionKey);
});
const getSessionExtensions = vi.fn(async () => fakeExtensions);
vi.mock('../../acp/session-extensions', () => ({
  addSessionExtension,
  removeSessionExtension,
  getSessionExtensions,
}));

let recoveryListener: ((recovering: boolean) => void) | undefined;
vi.mock('../../acp/acpConnection', () => ({
  subscribeToAcpRecovery: (listener: (recovering: boolean) => void) => {
    recoveryListener = listener;
    return () => {};
  },
}));

const SESSION_ID = 'session-1';

function installBridge(
  bridge: Partial<MemoryBridge>,
  memoryAgentAttach?: ReturnType<typeof vi.fn>
): void {
  Object.defineProperty(window, 'electron', {
    writable: true,
    value: {
      ...window.electron,
      memory: bridge,
      memoryAgent: memoryAgentAttach ? { attach: memoryAgentAttach } : undefined,
    },
  });
}

function withSettings(
  settings: MemorySettings,
  attach = vi.fn().mockResolvedValue({
    url: 'http://127.0.0.1:1234/memory-agent/abc/mcp',
    token: 'tok',
  })
) {
  installBridge(
    { getSettings: vi.fn().mockResolvedValue(settings) } as Partial<MemoryBridge>,
    attach
  );
  return attach;
}

describe('syncMemoryAgentExtension', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    resetMemoryBridgeForTests();
    fakeExtensions = [];
    recoveryListener = undefined;
    const { resetMemoryAgentAttachForTests } = await import('./memoryAgentAttach');
    resetMemoryAgentAttachForTests();
  });

  it("attaches the endpoint once for mode 'tools', even under a StrictMode double effect", async () => {
    const attach = withSettings({ backend: 'milamem', mode: 'tools' });
    const { syncMemoryAgentExtension } = await import('./memoryAgentAttach');

    await Promise.all([syncMemoryAgentExtension(SESSION_ID), syncMemoryAgentExtension(SESSION_ID)]);

    expect(attach).toHaveBeenCalledTimes(1);
    expect(attach).toHaveBeenCalledWith(SESSION_ID);
    expect(addSessionExtension).toHaveBeenCalledTimes(1);
    expect(addSessionExtension).toHaveBeenCalledWith(
      SESSION_ID,
      expect.objectContaining({
        type: 'streamable_http',
        name: 'skink_memory',
        uri: 'http://127.0.0.1:1234/memory-agent/abc/mcp',
        headers: { Authorization: 'Bearer tok' },
      })
    );
    expect(removeSessionExtension).not.toHaveBeenCalled();
  });

  it("attaches for mode 'both' too", async () => {
    withSettings({ backend: 'milamem', mode: 'both' });
    const { syncMemoryAgentExtension } = await import('./memoryAgentAttach');

    await syncMemoryAgentExtension(SESSION_ID);

    expect(addSessionExtension).toHaveBeenCalledTimes(1);
  });

  it("doesn't attach again once it's already present", async () => {
    const attach = withSettings({ backend: 'milamem', mode: 'tools' });
    fakeExtensions = [
      {
        type: 'streamable_http',
        name: 'skink_memory',
        uri: 'http://127.0.0.1:1234/memory-agent/abc/mcp',
        extensionKey: 'skink_memory-key',
      },
    ];
    const { syncMemoryAgentExtension } = await import('./memoryAgentAttach');

    await syncMemoryAgentExtension(SESSION_ID);

    expect(attach).not.toHaveBeenCalled();
    expect(addSessionExtension).not.toHaveBeenCalled();
  });

  it("removes it for mode 'turn' (backend 'milamem'), since recall is agent-initiated only in 'tools'/'both'", async () => {
    withSettings({ backend: 'milamem', mode: 'turn' });
    fakeExtensions = [
      {
        type: 'streamable_http',
        name: 'skink_memory',
        uri: 'http://127.0.0.1:1234/memory-agent/abc/mcp',
        extensionKey: 'skink_memory-key',
      },
    ];
    const { syncMemoryAgentExtension } = await import('./memoryAgentAttach');

    await syncMemoryAgentExtension(SESSION_ID);

    expect(removeSessionExtension).toHaveBeenCalledWith(SESSION_ID, 'skink_memory-key');
    expect(addSessionExtension).not.toHaveBeenCalled();
  });

  it("removes it for backend 'goose', and does nothing when it isn't present", async () => {
    withSettings({ backend: 'goose', mode: 'tools' });
    fakeExtensions = [];
    const { syncMemoryAgentExtension } = await import('./memoryAgentAttach');

    await syncMemoryAgentExtension(SESSION_ID);

    expect(removeSessionExtension).not.toHaveBeenCalled();
    expect(addSessionExtension).not.toHaveBeenCalled();
  });

  it("removes it for backend 'off'", async () => {
    withSettings({ backend: 'off', mode: 'tools' });
    fakeExtensions = [
      {
        type: 'streamable_http',
        name: 'skink_memory',
        uri: 'http://127.0.0.1:1234/memory-agent/abc/mcp',
        extensionKey: 'skink_memory-key',
      },
    ];
    const { syncMemoryAgentExtension } = await import('./memoryAgentAttach');

    await syncMemoryAgentExtension(SESSION_ID);

    expect(removeSessionExtension).toHaveBeenCalledWith(SESSION_ID, 'skink_memory-key');
  });

  it('re-attaches after an ACP reconnect for every session synced so far', async () => {
    const attach = withSettings({ backend: 'milamem', mode: 'tools' });
    const { syncMemoryAgentExtension } = await import('./memoryAgentAttach');

    await syncMemoryAgentExtension(SESSION_ID);
    expect(attach).toHaveBeenCalledTimes(1);

    // The extension is still "present" in the fake store, so a second attach
    // attempt alone wouldn't prove anything; drop it first, the way a
    // reconnect that lost session state would, then let recovery re-sync.
    fakeExtensions = [];
    expect(recoveryListener).toBeDefined();
    recoveryListener?.(false);
    await vi.waitFor(() => expect(addSessionExtension).toHaveBeenCalledTimes(2));
  });

  it("doesn't attach while recovery is still in progress", async () => {
    withSettings({ backend: 'milamem', mode: 'tools' });
    const { syncMemoryAgentExtension } = await import('./memoryAgentAttach');
    await syncMemoryAgentExtension(SESSION_ID);
    addSessionExtension.mockClear();

    recoveryListener?.(true);

    expect(addSessionExtension).not.toHaveBeenCalled();
  });
});
