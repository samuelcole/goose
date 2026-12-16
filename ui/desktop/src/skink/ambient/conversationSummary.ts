// A short summary of each conversation Skink heard (SKK-263, from SKK-166),
// kept as its own memory beside what was said: the long-term entry for a
// conversation, found again by its conversation id.

import { summaryPartPrompt } from './prompts';
import type { ConversationInfo, ConversationSource, Recall, TranscriptLine } from './types';
import { parseSummaryPart, type SummaryPart } from './verdicts';

const SUMMARY_PREFIX = 'Summary of ';
// About ten minutes of a meeting: enough for a small model to cover in full.
// Once split, parts run from 75 to 125 lines, so none is a small leftover.
const PART_LINES = 100;
const WHO = { you: 'You', others: 'The others', unclear: 'Someone' } as const;

// The whole summary grows with the square root of the meeting's length, then is
// shared between its parts: finer for a short call, coarser for a long meeting.
// 0.85 roughly matches a cloud notetaker on three real meetings (25-57 minutes).
// Never fewer than three a part, as before, however short the conversation.
function pointsPerPart(lines: number, parts: number): number {
  return Math.max(3, Math.ceil(Math.round(0.85 * Math.sqrt(lines)) / parts));
}
const sameStep = (what: string) =>
  what
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

// Small models write "the user" despite the prompt, and copy the transcript's
// speaker labels as if they were names; the card speaks to the user.
const YOU: [RegExp, string][] = [
  [/\b(?:the )?others on the call(['\u2019])s\b/gi, 'the others$1'],
  [/\b(?:the )?others on the call (?:is|are)\b/gi, 'the others are'],
  [/\b(?:the )?others on the call (?:was|were)\b/gi, 'the others were'],
  [/\b(?:the )?others on the call (?:has|have)\b/gi, 'the others have'],
  [/\b(?:the )?others on the call\b/gi, 'the others'],
  [/\bsomeone in the room\b/gi, 'someone'],
  [/\bthe user is\b/gi, 'you are'],
  [/\bthe user was\b/gi, 'you were'],
  [/\bthe user has\b/gi, 'you have'],
  [/\bthe user's\b/gi, 'your'],
  [/\bthe user\b/gi, 'you'],
  [/\bthe speaker\b/gi, 'someone'],
];
function toYou(text: string): string {
  const said = YOU.reduce((out, [pattern, word]) => out.replace(pattern, word), text);
  return said.charAt(0).toUpperCase() + said.slice(1);
}

/** Sections the note card shows: "## heading" lines and "- point" lines. */
function joinParts(parts: SummaryPart[], perPart: number): string | undefined {
  const sections = parts
    .filter((part) => part.points.length > 0)
    .flatMap((part) => {
      const points = part.points.slice(0, perPart).map(toYou);
      // Points are listed under a heading; without one they read as plain sentences.
      return part.topic
        ? [`## ${part.topic}`, ...points.map((point) => `- ${point}`)]
        : [points.join(' ')];
    });
  const steps = (['you', 'others', 'unclear'] as const).flatMap((who) => {
    const seen = new Set<string>();
    return parts
      .flatMap((part) => part.nextSteps.filter((s) => s.who === who))
      .filter((s) => !seen.has(sameStep(s.what)) && seen.add(sameStep(s.what)))
      .map((s) => `- ${WHO[who]}: ${toYou(s.what)}`);
  });
  const text = [...sections, ...(steps.length ? ['## Next steps', ...steps] : [])].join('\n');
  return text || undefined;
}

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
  // Equal parts: a few leftover lines on their own got a section of filler.
  const count = Math.max(1, Math.round(lines.length / PART_LINES));
  const cut = (i: number) => Math.round((i * lines.length) / count);
  const perPart = pointsPerPart(lines.length, count);
  const parts: SummaryPart[] = [];
  for (let i = 0; i < count; i++) {
    const part = lines.slice(cut(i), cut(i + 1));
    const reply = await deps
      .complete('summarize', summaryPartPrompt(conversation, part, i + 1, count, perPart))
      .catch(() => '');
    const parsed = parseSummaryPart(reply);
    if (parsed) parts.push(parsed);
  }
  const summary = joinParts(parts, perPart);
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
