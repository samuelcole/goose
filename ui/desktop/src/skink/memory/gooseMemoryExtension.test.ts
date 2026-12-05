import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MemoryBridge, MemorySettings } from './types';
import { resetMemoryBridgeForTests } from './memoryBridge';

// A small fake store, so a sync that runs after an earlier add or remove has
// actually completed sees its effect, the way a real ACP session would.
let fakeExtensions: { type: 'builtin'; name: string; extensionKey: string }[] = [];
const addSessionExtension = vi.fn(async (_sessionId: string, config: { name: string }) => {
  fakeExtensions.push({ type: 'builtin', name: config.name, extensionKey: `${config.name}-key` });
});
const removeSessionExtension = vi.fn(async (_sessionId: string, extensionKey: string) => {
  fakeExtensions = fakeExtensions.filter((ext) => ext.extensionKey !== extensionKey);
});
const getSessionExtensions = vi.fn(async () => fakeExtensions);
vi.mock('../../acp/session-extensions', () => ({
  addSessionExtension,
  removeSessionExtension,
  getSessionExtensions,
}));

vi.mock('../../acp/acpConnection', () => ({
  subscribeToAcpRecovery: () => () => {},
}));

const SESSION_ID = 'session-1';

function installBridge(bridge: Partial<MemoryBridge>): void {
  Object.defineProperty(window, 'electron', {
    writable: true,
    value: { ...window.electron, memory: bridge },
  });
}

function withSettings(settings: MemorySettings) {
  installBridge({ getSettings: vi.fn().mockResolvedValue(settings) } as Partial<MemoryBridge>);
}

describe('syncGooseMemoryExtension', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    resetMemoryBridgeForTests();
    fakeExtensions = [];
    const { resetGooseMemoryExtensionForTests } = await import('./gooseMemoryExtension');
    resetGooseMemoryExtensionForTests();
  });

  it("adds goose's built-in memory extension once for backend 'goose', even under a StrictMode double effect", async () => {
    withSettings({ backend: 'goose', mode: 'turn' });
    const { syncGooseMemoryExtension } = await import('./gooseMemoryExtension');

    await Promise.all([syncGooseMemoryExtension(SESSION_ID), syncGooseMemoryExtension(SESSION_ID)]);

    expect(addSessionExtension).toHaveBeenCalledTimes(1);
    expect(addSessionExtension).toHaveBeenCalledWith(SESSION_ID, {
      type: 'builtin',
      name: 'memory',
    });
    expect(removeSessionExtension).not.toHaveBeenCalled();
  });

  it("doesn't add the extension again once it's already present", async () => {
    withSettings({ backend: 'goose', mode: 'turn' });
    fakeExtensions = [{ type: 'builtin', name: 'memory', extensionKey: 'memory-key' }];
    const { syncGooseMemoryExtension } = await import('./gooseMemoryExtension');

    await syncGooseMemoryExtension(SESSION_ID);

    expect(addSessionExtension).not.toHaveBeenCalled();
  });

  it("removes a globally-enabled memory extension for backend 'milamem'", async () => {
    withSettings({ backend: 'milamem', mode: 'turn' });
    fakeExtensions = [{ type: 'builtin', name: 'memory', extensionKey: 'memory-key' }];
    const { syncGooseMemoryExtension } = await import('./gooseMemoryExtension');

    await syncGooseMemoryExtension(SESSION_ID);

    expect(removeSessionExtension).toHaveBeenCalledWith(SESSION_ID, 'memory-key');
    expect(addSessionExtension).not.toHaveBeenCalled();
  });

  it("removes it for backend 'off' too, and does nothing when it isn't present", async () => {
    withSettings({ backend: 'off', mode: 'turn' });
    fakeExtensions = [];
    const { syncGooseMemoryExtension } = await import('./gooseMemoryExtension');

    await syncGooseMemoryExtension(SESSION_ID);

    expect(removeSessionExtension).not.toHaveBeenCalled();
    expect(addSessionExtension).not.toHaveBeenCalled();
  });
});
