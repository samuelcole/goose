import { subscribeToAcpRecovery } from '../../acp/acpConnection';
import {
  addSessionExtension,
  getSessionExtensions,
  removeSessionExtension,
} from '../../acp/session-extensions';
import { getSessionMemorySettings } from './memoryBridge';

// Matches built-in-extensions.json's "memory" entry.
const GOOSE_MEMORY_EXTENSION_NAME = 'memory';

const syncedSessions = new Set<string>();
const pendingSyncs = new Map<string, Promise<void>>();
let wiredRecovery = false;

async function findGooseMemoryExtension(sessionId: string) {
  const extensions = await getSessionExtensions(sessionId);
  return extensions.find(
    (extension) => extension.type === 'builtin' && extension.name === GOOSE_MEMORY_EXTENSION_NAME
  );
}

async function syncOnce(sessionId: string): Promise<void> {
  const settings = await getSessionMemorySettings(sessionId);
  const existing = await findGooseMemoryExtension(sessionId);

  // Exactly one memory system is active for a chat (CONTRACT.md). goose's
  // built-in extension is global once enabled, so a session that isn't using
  // it must remove it rather than rely on it being off by default.
  if (settings.backend === 'goose') {
    if (!existing) {
      await addSessionExtension(sessionId, { type: 'builtin', name: GOOSE_MEMORY_EXTENSION_NAME });
    }
    return;
  }

  if (existing) {
    await removeSessionExtension(sessionId, existing.extensionKey);
  }
}

function wireRecovery(): void {
  if (wiredRecovery) return;
  wiredRecovery = true;
  subscribeToAcpRecovery((recovering) => {
    if (recovering) return;
    for (const sessionId of syncedSessions) {
      syncGooseMemoryExtension(sessionId).catch((error: unknown) => {
        console.error('Failed to re-sync the memory extension after reconnect:', error);
      });
    }
  });
}

/**
 * Adds or removes goose's built-in memory extension for this chat session so
 * it matches the configured backend. Safe to call repeatedly for the same
 * session (React StrictMode's double effects, ACP reconnect): concurrent
 * calls are serialized, and each checks the session's current extensions
 * before acting.
 */
export async function syncGooseMemoryExtension(sessionId: string): Promise<void> {
  wireRecovery();
  syncedSessions.add(sessionId);

  const previous = pendingSyncs.get(sessionId) ?? Promise.resolve();
  const syncing = previous.then(() => syncOnce(sessionId));
  pendingSyncs.set(sessionId, syncing);
  try {
    await syncing;
  } finally {
    if (pendingSyncs.get(sessionId) === syncing) {
      pendingSyncs.delete(sessionId);
    }
  }
}

/** The in-flight sync for this session, if `syncGooseMemoryExtension` is currently running for it. */
export function pendingGooseMemorySync(sessionId: string): Promise<void> | undefined {
  return pendingSyncs.get(sessionId);
}

/** Whether `syncGooseMemoryExtension` has ever been called for this session (settled or not). */
export function hasSyncedGooseMemoryExtension(sessionId: string): boolean {
  return syncedSessions.has(sessionId);
}

export function resetGooseMemoryExtensionForTests(): void {
  syncedSessions.clear();
  pendingSyncs.clear();
  wiredRecovery = false;
}
