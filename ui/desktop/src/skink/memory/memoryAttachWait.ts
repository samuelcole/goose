// Mirrors acp/webPane.ts's whenPagesAttached, for the memory extensions
// (gooseMemoryExtension.ts, memoryAgentAttach.ts): a chat's first message
// can be sent the moment its session loads, which is also when those
// syncs are starting, so without this a backend-'goose' chat's first turn
// can run before goose's built-in memory extension is actually attached.
//
// Unlike the pages attach (whose sync always starts synchronously from an
// earlier effect in the same React commit as the auto-submit effect, so
// something is already pending by the time the wait checks), a sync here
// is started from BaseChat's own effects too, but this wait doesn't lean on
// that ordering: if nothing is pending and this session has never been
// synced before, it starts the sync itself, so a wait that somehow runs
// before those effects still has something to wait for.
import {
  hasSyncedGooseMemoryExtension,
  pendingGooseMemorySync,
  syncGooseMemoryExtension,
} from './gooseMemoryExtension';
import {
  hasSyncedMemoryAgentExtension,
  pendingMemoryAgentSync,
  syncMemoryAgentExtension,
} from './memoryAgentAttach';

const ATTACH_WAIT_LIMIT_MS = 3000;

function joinOrStart(
  sessionId: string,
  pending: (sessionId: string) => Promise<void> | undefined,
  hasSynced: (sessionId: string) => boolean,
  start: (sessionId: string) => Promise<void>
): Promise<void> {
  const inFlight = pending(sessionId);
  if (inFlight) return inFlight;
  if (hasSynced(sessionId)) return Promise.resolve();
  return start(sessionId);
}

/**
 * Bounded wait for this session's memory extension sync(s) — goose's
 * built-in extension for backend 'goose', the agent's recall-only endpoint
 * for modes 'tools'/'both' — to settle. Call from the same submit path as
 * `whenPagesAttached`, before sending a prompt. Capped, and never failing,
 * so a slow or stuck sync never holds up the chat past limitMs.
 */
export async function whenMemoryAttached(
  sessionId: string,
  limitMs = ATTACH_WAIT_LIMIT_MS
): Promise<void> {
  const settling = Promise.all([
    joinOrStart(
      sessionId,
      pendingGooseMemorySync,
      hasSyncedGooseMemoryExtension,
      syncGooseMemoryExtension
    ),
    joinOrStart(
      sessionId,
      pendingMemoryAgentSync,
      hasSyncedMemoryAgentExtension,
      syncMemoryAgentExtension
    ),
  ])
    .then(() => {})
    .catch(() => {});

  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    settling,
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, limitMs);
    }),
  ]);
  clearTimeout(timer);
}
