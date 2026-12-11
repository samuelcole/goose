// A meeting the user asked Skink to listen to (SKK-166). Start and stop are
// the user's: they bound the conversation, since Solstone itself doesn't
// detect meetings. While listening, each read of the day's transcript passes
// on what's new as a segment.

import { createTranscriptCursor, solstoneDay } from './solstone';
import type { ConversationEvent, ConversationInfo } from './types';

export interface MeetingListenerDeps {
  /** The day's spoken transcript entries, in order. */
  readDay: (day: string) => Promise<string[]>;
  onEvent: (event: ConversationEvent) => void;
  now?: () => Date;
  newId?: () => string;
}

interface Listening {
  conversation: ConversationInfo;
  day: string;
  cursor: ReturnType<typeof createTranscriptCursor>;
}

export function createMeetingListener({
  readDay,
  onEvent,
  now = () => new Date(),
  newId = () => `meeting-${globalThis.crypto.randomUUID()}`,
}: MeetingListenerDeps) {
  let current: Listening | null = null;
  let reading: Promise<void> = Promise.resolve();

  async function read(state: Listening): Promise<void> {
    let entries: string[];
    try {
      entries = await readDay(state.day);
    } catch {
      return;
    }
    const lines = state.cursor.take(entries);
    if (lines.length > 0) {
      onEvent({ type: 'conversation.segment', conversation: state.conversation, lines });
    }
  }

  /** Reads never overlap, so lines arrive in order. */
  function queueRead(state: Listening): Promise<void> {
    reading = reading.then(() => read(state));
    return reading;
  }

  return {
    listening: () => current !== null,
    conversation: () => current?.conversation ?? null,

    start(title: string): ConversationInfo {
      if (current) return current.conversation;
      const startedAt = now();
      const conversation = { id: newId(), title, startedAt: startedAt.toISOString() };
      current = {
        conversation,
        day: solstoneDay(startedAt),
        cursor: createTranscriptCursor(solstoneDay(startedAt), conversation.startedAt),
      };
      onEvent({ type: 'conversation.started', conversation });
      return conversation;
    },

    async poll(): Promise<void> {
      if (current) await queueRead(current);
    },

    async stop(): Promise<void> {
      const state = current;
      if (!state) return;
      current = null;
      await queueRead(state);
      onEvent({
        type: 'conversation.ended',
        conversation: state.conversation,
        endedAt: now().toISOString(),
      });
    },
  };
}
