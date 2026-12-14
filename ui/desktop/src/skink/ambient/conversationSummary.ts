// A short summary of each conversation Skink heard (SKK-263, from SKK-166),
// kept as its own memory beside what was said: the long-term entry for a
// conversation, found again by its conversation id.

import { summaryPrompt } from './prompts';
import type { ConversationInfo, ConversationSource, Recall, TranscriptLine } from './types';
import { parseSummary } from './verdicts';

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

export interface SummaryDeps {
  /** A local model's reply; '' is silence. */
  complete: (task: 'summarize', prompt: string) => Promise<string>;
  retainConversation: (at: string, conversation: ConversationSource, text: string) => Promise<void>;
}

/** Summarizes what was said and keeps the summary; undefined when there is none. */
export async function summarizeConversation(
  deps: SummaryDeps,
  conversation: ConversationInfo,
  lines: TranscriptLine[]
): Promise<string | undefined> {
  if (lines.length === 0) return undefined;
  const summary = parseSummary(
    await deps.complete('summarize', summaryPrompt(conversation, lines)).catch(() => '')
  );
  if (!summary) return undefined;
  const last = lines[lines.length - 1];
  await deps.retainConversation(
    last.at,
    { id: conversation.id, title: conversation.title, lines: [lines[0].index, last.index] },
    summaryMemory(conversation.title, summary)
  );
  return summary;
}

/** The summary kept of the conversation a memory came from, if memory has one. */
export async function findSummary(
  recall: Recall,
  source: { conversationId?: string; title: string }
): Promise<string | undefined> {
  const id = source.conversationId;
  if (!id) return undefined;
  const recalled = await recall(`${SUMMARY_PREFIX}${JSON.stringify(source.title)}`).catch(() => []);
  for (const memory of recalled) {
    if (memory.provenance?.conversation?.id !== id) continue;
    const summary = summaryFrom(memory.content, source.title);
    if (summary) return summary;
  }
  return undefined;
}
