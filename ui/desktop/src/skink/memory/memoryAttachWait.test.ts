import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MemoryBridge, MemorySettings } from './types';
import { resetMemoryBridgeForTests } from './memoryBridge';

// Same fake extension store style as gooseMemoryExtension.test.ts and
// memoryAgentAttach.test.ts: a sync that runs after an earlier add has
// actually completed sees its effect.
let fakeExtensions: { type: string; name: string; extensionKey: string }[] = [];
const addSessionExtension = vi.fn(
  async (_sessionId: string, config: { type: string; name: string }) => {
    fakeExtensions.push({
      type: config.type,
      name: config.name,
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

describe('whenMemoryAttached', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    resetMemoryBridgeForTests();
    fakeExtensions = [];
    const { resetGooseMemoryExtensionForTests } = await import('./gooseMemoryExtension');
    const { resetMemoryAgentAttachForTests } = await import('./memoryAgentAttach');
    resetGooseMemoryExtensionForTests();
    resetMemoryAgentAttachForTests();
  });

  // This is what BaseChat's own `handleSubmit` relies on: when the first
  // (auto-submitted) message of a backend-'goose' chat can be sent before
  // the sync effect even starts, the submit path itself must start it and
  // wait, so the prompt is never sent ahead of the extension it depends on.
  it("starts the sync itself and waits for it when nothing is pending yet (backend 'goose')", async () => {
    withSettings({ backend: 'goose', mode: 'turn' });
    const { whenMemoryAttached } = await import('./memoryAttachWait');

    const order: string[] = [];
    addSessionExtension.mockImplementationOnce(async (_sessionId, config) => {
      fakeExtensions.push({ type: config.type, name: config.name, extensionKey: 'memory-key' });
      order.push('attach');
    });

    await whenMemoryAttached(SESSION_ID);
    order.push('sent');

    expect(order).toEqual(['attach', 'sent']);
    expect(addSessionExtension).toHaveBeenCalledWith(SESSION_ID, {
      type: 'builtin',
      name: 'memory',
    });
  });

  it("joins a sync already started by BaseChat's own effect, rather than starting a second one", async () => {
    withSettings({ backend: 'goose', mode: 'turn' });
    const { syncGooseMemoryExtension } = await import('./gooseMemoryExtension');
    const { whenMemoryAttached } = await import('./memoryAttachWait');

    const alreadyRunning = syncGooseMemoryExtension(SESSION_ID);
    await whenMemoryAttached(SESSION_ID);
    await alreadyRunning;

    expect(addSessionExtension).toHaveBeenCalledTimes(1);
  });

  it('does nothing (and resolves promptly) once this session has already synced', async () => {
    withSettings({ backend: 'milamem', mode: 'turn' });
    const { syncGooseMemoryExtension } = await import('./gooseMemoryExtension');
    const { syncMemoryAgentExtension } = await import('./memoryAgentAttach');
    const { whenMemoryAttached } = await import('./memoryAttachWait');

    await syncGooseMemoryExtension(SESSION_ID);
    await syncMemoryAgentExtension(SESSION_ID);
    addSessionExtension.mockClear();
    removeSessionExtension.mockClear();

    await whenMemoryAttached(SESSION_ID);

    expect(addSessionExtension).not.toHaveBeenCalled();
    expect(removeSessionExtension).not.toHaveBeenCalled();
  });

  it('never waits past its own limit for a slow sync, and never throws', async () => {
    withSettings({ backend: 'goose', mode: 'turn' });
    addSessionExtension.mockImplementationOnce(() => new Promise(() => {}));
    const { whenMemoryAttached } = await import('./memoryAttachWait');

    const started = Date.now();
    await expect(whenMemoryAttached(SESSION_ID, 50)).resolves.toBeUndefined();
    expect(Date.now() - started).toBeLessThan(1000);
  });
});
