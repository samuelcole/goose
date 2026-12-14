// Following the user's conversations in the app (SKK-166): while the user
// has it on, what Solstone transcribes passes through the attention
// pipeline, split into conversations by gaps in speech, and what Skink has
// to say comes back as notes with sources. When a conversation ends, what
// was said is offered to memory, which keeps it only when memory is on.

import { createAttention } from './attention';
import { createConversationFollower } from './follower';
import { judgePrompt, reflectionPrompt } from './prompts';
import { conversationMemories } from './replay';
import { readSolstoneDay, type SolstoneCall } from './solstone';
import type { ConversationEvent, ConversationSource, Intervention, Recall } from './types';
import { parseJudgeVerdict, parseReflectionVerdict } from './verdicts';

export interface MeetingControllerDeps {
  /** Connects to the user's journal, signing in the first time. */
  openJournal: () => Promise<SolstoneCall>;
  recall: Recall;
  /** A local model's reply; '' is silence. */
  complete: (task: 'judge' | 'reflect', prompt: string) => Promise<string>;
  retainConversation: (at: string, conversation: ConversationSource, text: string) => Promise<void>;
  onNote: (intervention: Intervention, title: string) => void;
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
