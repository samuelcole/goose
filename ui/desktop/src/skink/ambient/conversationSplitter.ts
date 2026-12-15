// Turns timestamped speech into conversations (SKK-263, from SKK-166): a
// silence longer than the gap ends one, and the next words start another.
// A transcriber can fall far behind during a long conversation, so one ended
// for quiet is picked back up when later lines show there was no real gap.
// Where the lines come from is up to the caller.

import type { ConversationEvent, ConversationInfo, SpokenLine } from './types';

/** Silence longer than this ends a conversation. */
export const CONVERSATION_GAP_MS = 5 * 60_000;
/** How far behind a transcriber may run before quiet is taken as an end. */
export const TRANSCRIPT_LAG_MS = 7 * 60_000;

export interface ConversationSplitterDeps {
  onEvent: (event: ConversationEvent) => void;
  now?: () => Date;
  newId?: () => string;
  gapMs?: number;
  lagMs?: number;
}

interface Open {
  conversation: ConversationInfo;
  next: number;
  lastAt: number;
}

function titleFor(at: Date): string {
  return `Conversation at ${at.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`;
}

export function createConversationSplitter({
  onEvent,
  now = () => new Date(),
  newId = () => `conversation-${globalThis.crypto.randomUUID()}`,
  gapMs = CONVERSATION_GAP_MS,
  lagMs = TRANSCRIPT_LAG_MS,
}: ConversationSplitterDeps) {
  let current: Open | null = null;
  let last: Open | null = null;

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

  function begin(at: number): Open {
    const conversation = {
      id: newId(),
      title: titleFor(new Date(at)),
      startedAt: new Date(at).toISOString(),
    };
    onEvent({ type: 'conversation.started', conversation });
    return { conversation, next: 0, lastAt: at };
  }

  return {
    current: () => current?.conversation ?? null,

    /** New lines, each given once. One delivered late stays in the conversation going on. */
    take(lines: SpokenLine[]): void {
      let batch: SpokenLine[] = [];
      const flush = () => {
        if (current && batch.length > 0) {
          const open = current;
          onEvent({
            type: 'conversation.segment',
            conversation: open.conversation,
            lines: batch.map((line) => ({ ...line, index: open.next++ })),
          });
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
        batch.push(line);
        current.lastAt = Math.max(current.lastAt, at);
      }
      flush();
    },

    /** Ends the conversation going on once it has been quiet past the gap and the lag. */
    tick(): void {
      if (current && now().getTime() - current.lastAt > gapMs + lagMs) end();
    },

    /** Ends the conversation going on, and starts the next one afresh. */
    stop(): void {
      end();
      last = null;
    },

    /** Where to read again from after a restart, so nothing unsaved is missed. */
    resumePoint(): Date | null {
      if (current) return new Date(current.conversation.startedAt);
      if (last) return new Date(last.lastAt + 1000);
      return null;
    },
  };
}
