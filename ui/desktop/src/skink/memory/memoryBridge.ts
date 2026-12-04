import type { MemoryBridge, MemorySettings } from './types';

// window.electron's ElectronAPI type doesn't carry `memory` yet; it's owned by
// another unit. Read it dynamically so this module works whether or not that
// unit's preload change has landed, and whether or not the bridge is ready.
export function getMemoryBridge(): MemoryBridge | undefined {
  const electron = (window as { electron?: unknown }).electron;
  if (!electron) return undefined;
  return (electron as { memory?: MemoryBridge }).memory;
}

const OFF_SETTINGS: MemorySettings = { backend: 'off', mode: 'turn' };

const settingsBySession = new Map<string, Promise<MemorySettings>>();

/**
 * Settings are read once per chat (CONTRACT.md: "switching takes effect for
 * new chats"). Concurrent calls for the same session share one in-flight
 * request, which also makes this safe under React StrictMode's double effects.
 */
export function getSessionMemorySettings(sessionId: string): Promise<MemorySettings> {
  let pending = settingsBySession.get(sessionId);
  if (!pending) {
    const bridge = getMemoryBridge();
    pending = bridge
      ? bridge.getSettings().catch(() => OFF_SETTINGS)
      : Promise.resolve(OFF_SETTINGS);
    settingsBySession.set(sessionId, pending);
  }
  return pending;
}

export function resetMemoryBridgeForTests(): void {
  settingsBySession.clear();
}
