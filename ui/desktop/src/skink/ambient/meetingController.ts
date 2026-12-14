// Following the user's conversations in the app (SKK-166): while the user
// has it on, what Solstone transcribes passes through the attention
// pipeline, split into conversations by gaps in speech, and what Skink has
// to say comes back as notes with sources. When a conversation ends, what
// was said is offered to memory, which keeps it only when memory is on.

import { createAttention } from './attention';
import { createConversationFollower } from './follower';
import { judgePrompt, reflectionPrompt, summaryPrompt } from './prompts';
import { conversationMemories } from './replay';
import { readSolstoneDay, type SolstoneCall } from './solstone';
import type {
  ConversationEvent,
  ConversationInfo,
  ConversationSource,
  Intervention,
  Recall,
  TranscriptLine,
} from './types';

const SUMMARY_PREFIX = 'Summary of ';

/** How a conversation's summary is kept, so it can be told apart from what was said. */
export function summaryMemory(title: string, summary: string): string {
  return `${SUMMARY_PREFIX}${JSON.stringify(title)}: ${summary}`;
}

/** The summary in a memory kept by `summaryMemory`, if it is one. */
export function summaryFrom(content: string, title: string): string | undefined {
  const prefix = `${SUMMARY_PREFIX}${JSON.stringify(title)}: `;
  return content.startsWith(prefix) ? content.slice(prefix.length) : undefined;
}
import { parseJudgeVerdict, parseReflectionVerdict, parseSummary } from './verdicts';

export interface MeetingControllerDeps {
  /** Connects to the user's journal, signing in the first time. */
  openJournal: () => Promise<SolstoneCall>;
  recall: Recall;
  /** A local model's reply; '' is silence. */
  complete: (task: 'judge' | 'reflect' | 'summarize', prompt: string) => Promise<string>;
  retainConversation: (at: string, conversation: ConversationSource, text: string) => Promise<void>;
  onNote: (intervention: Intervention, title: string) => void;
  /** A finished conversation's summary, also kept as its own memory. */
  onSummary?: (conversationId: string, summary: string) => void;
  now?: () => Date;
  newId?: () => string;
  gapMs?: number;
  lagMs?: number;
}

export interface MeetingState {
  following: boolean;
  /** The conversation going on now, if any. */
  title?: string;
}

export function createMeetingController(deps: MeetingControllerDeps) {
  let journal: SolstoneCall | null = null;
  const titles = new Map<string, string>();

  async function summarize(conversation: ConversationInfo, lines: TranscriptLine[]) {
    if (lines.length === 0) return;
    const summary = parseSummary(
      await deps.complete('summarize', summaryPrompt(conversation, lines)).catch(() => '')
    );
    if (!summary) return;
    const reference = {
      id: conversation.id,
      title: conversation.title,
      lines: [lines[0].index, lines[lines.length - 1].index] as [number, number],
    };
    await deps.retainConversation(
      lines[lines.length - 1].at,
      reference,
      summaryMemory(conversation.title, summary)
    );
    deps.onSummary?.(conversation.id, summary);
  }

  const attention = createAttention({
    recall: deps.recall,
    minScore: 0,
    judge: async ({ conversation, lines, candidates }) =>
      parseJudgeVerdict(await deps.complete('judge', judgePrompt(conversation, lines, candidates))),
    reflect: async ({ conversation, lines, related }) =>
      parseReflectionVerdict(
        await deps.complete('reflect', reflectionPrompt(conversation, lines, related))
      ),
    onIntervention: (intervention) =>
      deps.onNote(intervention, titles.get(intervention.conversationId) ?? ''),
    onConversationEnded: async (conversation, lines) => {
      for (const memory of conversationMemories(conversation, lines)) {
        const reference = memory.provenance.conversation;
        if (reference)
          await deps.retainConversation(memory.provenance.at, reference, memory.content);
      }
      await summarize(conversation, lines);
      titles.delete(conversation.id);
    },
  });

  // Events reach attention one at a time, in the order they happened.
  let handling: Promise<void> = Promise.resolve();
  function dispatch(event: ConversationEvent): void {
    if (event.type === 'conversation.started')
      titles.set(event.conversation.id, event.conversation.title);
    handling = handling.then(() => attention.handle(event)).catch(() => undefined);
  }

  const follower = createConversationFollower({
    readDay: (day) => (journal ? readSolstoneDay(journal, day) : Promise.resolve([])),
    onEvent: dispatch,
    now: deps.now,
    newId: deps.newId,
    gapMs: deps.gapMs,
    lagMs: deps.lagMs,
  });

  return {
    state(): MeetingState {
      const conversation = follower.current();
      return { following: follower.following(), title: conversation?.title };
    },

    resumeFrom: () => follower.resumeFrom(),

    /** Follows from `since` (now, by default), connecting to the journal the first time. */
    async follow(since?: Date): Promise<void> {
      if (follower.following()) return;
      journal ??= await deps.openJournal();
      follower.start(since);
    },

    async poll(): Promise<void> {
      await follower.poll();
      await handling;
    },

    /** Ends the conversation going on now, if any, and stops reading. */
    async pause(): Promise<void> {
      await follower.pause();
      await handling;
    },
  };
}
