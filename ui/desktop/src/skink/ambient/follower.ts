// Following the user's conversations while they've switched listening on
// (SKK-166). Solstone records and transcribes all along; Skink reads what it
// wrote since following began and finds where conversations start and end:
// a gap in speech ends one, and the next words start another. The journal
// can fall far behind during a long meeting, so a conversation ended for
// quiet is picked back up when later lines show there was no real gap.

import { createTranscriptCursor, solstoneDay } from './solstone';
import type { ConversationEvent, ConversationInfo, TranscriptLine } from './types';

export interface ConversationFollowerDeps {
  readDay: (day: string) => Promise<string[]>;
  onEvent: (event: ConversationEvent) => void;
  now?: () => Date;
  newId?: () => string;
  /** Silence this long between two lines starts a new conversation. */
  gapMs?: number;
  /** How far behind the journal's transcript may run. */
  lagMs?: number;
}

interface Current {
  conversation: ConversationInfo;
  next: number;
  lastAt: number;
}

function titleFor(at: Date): string {
  return `Conversation at ${at.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`;
}

/** Silence longer than this ends a conversation. */
export const CONVERSATION_GAP_MS = 5 * 60_000;

export function createConversationFollower({
  readDay,
  onEvent,
  now = () => new Date(),
  newId = () => `conversation-${globalThis.crypto.randomUUID()}`,
  gapMs = CONVERSATION_GAP_MS,
  lagMs = 7 * 60_000,
}: ConversationFollowerDeps) {
  let since: Date | null = null;
  let day = '';
  let cursor: ReturnType<typeof createTranscriptCursor> | null = null;
  let current: Current | null = null;
  let last: Current | null = null;
  let reading: Promise<void> = Promise.resolve();

  function end(): void {
    if (!current) return;
    onEvent({
      type: 'conversation.ended',
      conversation: current.conversation,
      endedAt: new Date(current.lastAt).toISOString(),
    });
    last = current;
    current = null;
  }

  function begin(at: number): Current {
    const conversation = {
      id: newId(),
      title: titleFor(new Date(at)),
      startedAt: new Date(at).toISOString(),
    };
    onEvent({ type: 'conversation.started', conversation });
    return { conversation, next: 0, lastAt: at };
  }

  function take(lines: TranscriptLine[]): void {
    let batch: TranscriptLine[] = [];
    const flush = () => {
      if (current && batch.length > 0) {
        onEvent({ type: 'conversation.segment', conversation: current.conversation, lines: batch });
      }
      batch = [];
    };
    for (const line of lines) {
      const at = Date.parse(line.at);
      if (current && at - current.lastAt > gapMs) {
        flush();
        end();
      }
      if (!current && last && at - last.lastAt <= gapMs) {
        onEvent({ type: 'conversation.started', conversation: last.conversation });
        current = last;
      }
      current ??= begin(at);
      batch.push({ ...line, index: current.next++ });
      current.lastAt = at;
    }
    flush();
  }

  async function read(): Promise<void> {
    if (!since) return;
    const today = solstoneDay(now());
    if (today !== day) {
      day = today;
      const startOfDay = new Date(now());
      startOfDay.setHours(0, 0, 0, 0);
      const from = since > startOfDay ? since : startOfDay;
      cursor = createTranscriptCursor(day, from.toISOString());
    }
    let entries: string[];
    try {
      entries = await readDay(day);
    } catch {
      return;
    }
    if (!since || !cursor) return;
    take(cursor.take(entries));
    if (current && now().getTime() - current.lastAt > gapMs + lagMs) end();
  }

  return {
    following: () => since !== null,
    current: () => current?.conversation ?? null,

    /** Where to read from after a restart so nothing unsaved is missed. */
    resumeFrom(): Date | null {
      if (!since) return null;
      if (current) return new Date(current.conversation.startedAt);
      if (last) return new Date(last.lastAt + 1000);
      return since;
    },

    start(from: Date = now()): void {
      if (since) return;
      since = from;
      day = '';
    },

    poll(): Promise<void> {
      reading = reading.then(read);
      return reading;
    },

    async pause(): Promise<void> {
      await reading;
      since = null;
      cursor = null;
      end();
      last = null;
    },
  };
}
