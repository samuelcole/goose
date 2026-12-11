// Listening to a meeting in the app (SKK-166): the user starts and stops it;
// meanwhile, what Solstone transcribes passes through the attention
// pipeline, and what Skink has to say comes back as notes with sources.
// When it ends, what was said is offered to memory, which keeps it only when
// memory is on.

import { createAttention } from './attention';
import { createMeetingListener } from './listener';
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
}

export interface MeetingState {
  listening: boolean;
  title?: string;
  since?: string;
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
    handling = handling.then(() => attention.handle(event)).catch(() => undefined);
  }

  const listener = createMeetingListener({
    readDay: (day) => {
      if (!journal) return Promise.resolve([]);
      return readSolstoneDay(journal, day);
    },
    onEvent: dispatch,
    now: deps.now,
    newId: deps.newId,
  });

  return {
    state(): MeetingState {
      const conversation = listener.conversation();
      return conversation
        ? { listening: true, title: conversation.title, since: conversation.startedAt }
        : { listening: false };
    },

    async start(title: string): Promise<void> {
      if (listener.listening()) return;
      journal ??= await deps.openJournal();
      const conversation = listener.start(title);
      titles.set(conversation.id, title);
    },

    async poll(): Promise<void> {
      await listener.poll();
      await handling;
    },

    async stop(): Promise<void> {
      await listener.stop();
      await handling;
    },
  };
}
