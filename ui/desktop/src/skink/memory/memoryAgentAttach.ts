// Attaches (or detaches) the agent's own memory endpoint
// (memoryAgentServer.ts) for a chat session, so the agent has the `recall`
// tool exactly when CONTRACT.md's modes 'tools' or 'both' apply, and never
// otherwise. Mirrors gooseMemoryExtension.ts's sync pattern: idempotent
// under React StrictMode's double effects, serialized per session, and
// re-synced after an ACP reconnect.
import { subscribeToAcpRecovery } from '../../acp/acpConnection';
import {
  addSessionExtension,
  getSessionExtensions,
  removeSessionExtension,
} from '../../acp/session-extensions';
import { getSessionMemorySettings } from './memoryBridge';

// Deliberately not "memory": goose's built-in memory extension is already
// named that (gooseMemoryExtension.ts), and the two are never both present
// for a session, but naming this one distinctly avoids any ambiguity about
// which "memory" extension a given chat has. goose exposes this tool to the
// agent as `skink_memory__recall`.
const MEMORY_AGENT_EXTENSION_NAME = 'skink_memory';

interface MemoryAgentBridge {
  attach(sessionId: string): Promise<{ url: string; token: string }>;
}

function getMemoryAgentBridge(): MemoryAgentBridge | undefined {
  const electron = (window as { electron?: unknown }).electron;
  if (!electron) return undefined;
  return (electron as { memoryAgent?: MemoryAgentBridge }).memoryAgent;
}

const syncedSessions = new Set<string>();
const pendingSyncs = new Map<string, Promise<void>>();
let wiredRecovery = false;

async function findMemoryAgentExtension(sessionId: string) {
  const extensions = await getSessionExtensions(sessionId);
  return extensions.find(
    (extension) =>
      extension.type === 'streamable_http' && extension.name === MEMORY_AGENT_EXTENSION_NAME
  );
}

async function syncOnce(sessionId: string): Promise<void> {
  const settings = await getSessionMemorySettings(sessionId);
  const existing = await findMemoryAgentExtension(sessionId);
  const shouldAttach =
    settings.backend === 'milamem' && (settings.mode === 'tools' || settings.mode === 'both');

  if (shouldAttach) {
    if (existing) return;
    const bridge = getMemoryAgentBridge();
    if (!bridge) return;
    const { url, token } = await bridge.attach(sessionId);
    await addSessionExtension(sessionId, {
      type: 'streamable_http',
      name: MEMORY_AGENT_EXTENSION_NAME,
      description: "The user's own stored memories. Offers `recall` only.",
      uri: url,
      headers: { Authorization: `Bearer ${token}` },
    });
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
      syncMemoryAgentExtension(sessionId).catch((error: unknown) => {
        console.error('Failed to re-sync the memory agent endpoint after reconnect:', error);
      });
    }
  });
}

/**
 * Adds or removes the agent's recall-only memory endpoint for this chat
 * session so it matches the configured backend and mode. Safe to call
 * repeatedly for the same session (React StrictMode's double effects, ACP
 * reconnect): concurrent calls are serialized, and each checks the
 * session's current extensions before acting.
 */
export async function syncMemoryAgentExtension(sessionId: string): Promise<void> {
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

/** The in-flight sync for this session, if `syncMemoryAgentExtension` is currently running for it. */
export function pendingMemoryAgentSync(sessionId: string): Promise<void> | undefined {
  return pendingSyncs.get(sessionId);
}

/** Whether `syncMemoryAgentExtension` has ever been called for this session (settled or not). */
export function hasSyncedMemoryAgentExtension(sessionId: string): boolean {
  return syncedSessions.has(sessionId);
}

export function resetMemoryAgentAttachForTests(): void {
  syncedSessions.clear();
  pendingSyncs.clear();
  wiredRecovery = false;
}
