// What Skink hears becomes conversations (SKK-264): lines are split into
// conversations by silence, kept in memory a few at a time as they come (so
// quitting mid-conversation loses nothing), and each conversation is
// summarized when it ends. Memory keeps them only when memory is on.
// A stretch that doesn't sound like a conversation (dictating to a voice
// tool, a video playing) is held back, and dropped if it never does.

import { createConversationSplitter } from '../ambient/conversationSplitter';
import { summarizeConversation } from '../ambient/conversationSummary';
import { conversationMemories } from '../ambient/replay';
import { soundsLikeConversation } from './conversationRule';
import type {
  ConversationEvent,
  ConversationInfo,
  ConversationSource,
  SpokenLine,
  TranscriptLine,
} from '../ambient/types';

export interface HeardConversation {
  conversation: ConversationInfo;
  lines: TranscriptLine[];
  endedAt: string;
  summary?: string;
}

/** A conversation that hasn't been handed over yet: still going, or being summarized. */
export interface ConversationProgress {
  conversation: ConversationInfo;
  lines: number;
  stage: 'going' | 'summarizing';
}

export interface ConversationKeeperDeps {
  retainConversation: (at: string, conversation: ConversationSource, text: string) => Promise<void>;
  /** A local model's reply; '' is silence. */
  complete: (task: 'summarize', prompt: string) => Promise<string>;
  onConversation: (conversation: HeardConversation) => void;
  onProgress?: (progress: ConversationProgress | undefined) => void;
  onError?: (error: unknown) => void;
  newId?: () => string;
  gapMs?: number;
  /** How far behind transcription may run before quiet counts as the end. */
  lagMs?: number;
  tickMs?: number;
  isConversation?: (lines: TranscriptLine[]) => boolean;
}

const SPAN = 3;

export function createConversationKeeper({
  retainConversation,
  complete,
  onConversation,
  onProgress = () => {},
  onError = () => {},
  newId,
  gapMs,
  lagMs = 60_000,
  tickMs = 15_000,
  isConversation = soundsLikeConversation,
}: ConversationKeeperDeps) {
  const open = new Map<
    string,
    { lines: TranscriptLine[]; pending: TranscriptLine[]; counts: boolean }
  >();

  const keep = async (conversation: ConversationInfo, lines: TranscriptLine[]) => {
    for (const memory of conversationMemories(conversation, lines, SPAN)) {
      const reference = memory.provenance.conversation;
      // A memory that can't be kept is lost, but the conversation goes on.
      if (reference)
        await retainConversation(memory.provenance.at, reference, memory.content).catch(onError);
    }
  };

  const handle = async (event: ConversationEvent) => {
    const { conversation } = event;
    if (event.type === 'conversation.started') {
      if (!open.has(conversation.id))
        open.set(conversation.id, { lines: [], pending: [], counts: false });
      return;
    }
    const state = open.get(conversation.id);
    if (!state) return;
    if (event.type === 'conversation.segment') {
      state.lines.push(...event.lines);
      state.pending.push(...event.lines);
      if (!state.counts) state.counts = isConversation(state.lines);
      if (!state.counts) return;
      onProgress({ conversation, lines: state.lines.length, stage: 'going' });
      while (state.pending.length >= SPAN) await keep(conversation, state.pending.splice(0, SPAN));
      return;
    }
    if (!state.counts) return;
    onProgress({ conversation, lines: state.lines.length, stage: 'summarizing' });
    if (state.pending.length > 0) await keep(conversation, state.pending.splice(0));
    const summary = await summarizeConversation(
      { complete, retainConversation },
      conversation,
      state.lines
    ).catch(() => undefined);
    onConversation({ conversation, lines: [...state.lines], endedAt: event.endedAt, summary });
    onProgress(undefined);
  };

  // Events are handled one at a time, in the order they happened.
  let handling: Promise<void> = Promise.resolve();
  const splitter = createConversationSplitter({
    onEvent: (event) => {
      handling = handling.then(() => handle(event)).catch(onError);
    },
    newId,
    gapMs,
    lagMs,
  });
  const timer = setInterval(() => splitter.tick(), tickMs);

  return {
    take(line: SpokenLine) {
      splitter.take([line]);
    },
    /** The conversation going on now, if any. */
    current: () => splitter.current(),
    stop() {
      clearInterval(timer);
      splitter.stop();
    },
  };
}
