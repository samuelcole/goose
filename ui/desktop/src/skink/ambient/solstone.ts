// Reading a Solstone journal's spoken transcript (SKK-166). Solstone records
// and transcribes; Skink only reads what it wrote, through the journal's MCP
// server, and treats every word as untrusted data.

import type { TranscriptLine } from './types';

type SpokenLine = Omit<TranscriptLine, 'index'>;

const ENTRY = /^\[(\d{2}):(\d{2}):(\d{2})\]\s+(.+?)(\s+\(owner\))?:\s+(.*)$/s;
const UNATTRIBUTED = /^\[(\d{2}):(\d{2}):(\d{2})\]\s*(.*)$/s;

/** Solstone escapes markdown punctuation in each entry with a backslash. */
function unescapeMarkdown(text: string): string {
  return text.replace(/\\(.)/gs, '$1');
}

function dayParts(day: string): [number, number, number] | null {
  const match = /^(\d{4})-?(\d{2})-?(\d{2})$/.exec(day);
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}

/**
 * One transcript entry, as `[HH:MM:SS] Speaker (owner): text` in the owner's time zone.
 * A line the journal couldn't attribute (`[HH:MM:SS] text`) is kept as an unknown speaker's.
 */
export function parseEntry(entry: string, day: string): SpokenLine | null {
  const date = dayParts(day);
  if (!date) return null;
  const plain = unescapeMarkdown(entry).trim();
  const attributed = ENTRY.exec(plain);
  const unattributed = attributed ? null : UNATTRIBUTED.exec(plain);
  const time = attributed ?? unattributed;
  if (!time) return null;
  const speaker = attributed ? attributed[4].trim() : 'Unknown speaker';
  const text = (attributed ? attributed[6] : (unattributed?.[4] ?? '')).trim();
  if (!text) return null;
  const at = new Date(
    date[0],
    date[1] - 1,
    date[2],
    Number(time[1]),
    Number(time[2]),
    Number(time[3])
  );
  return { at: at.toISOString(), speaker, isUser: !!attributed?.[5], text };
}

/** Today's day in the owner's time zone, as Solstone writes it. */
export function solstoneDay(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/**
 * Picks out what was said since listening started, from successive reads of
 * the whole day: each line once, numbered in the order it arrives.
 */
export function createTranscriptCursor(day: string, startedAt: string) {
  const start = Date.parse(startedAt);
  const seen = new Set<string>();
  let next = 0;
  return {
    take(entries: string[]): TranscriptLine[] {
      const lines: TranscriptLine[] = [];
      for (const entry of entries) {
        const line = parseEntry(entry, day);
        if (!line || Date.parse(line.at) < start) continue;
        const key = `${line.at}\u0000${line.speaker}\u0000${line.text}`;
        if (seen.has(key)) continue;
        seen.add(key);
        lines.push({ index: next++, ...line });
      }
      return lines;
    },
  };
}

export interface ToolResult {
  isError?: boolean;
  content?: { type: string; text?: string }[];
}

/** Calls one of the journal's tools, by its own name, with Skink as the client. */
export type SolstoneCall = (name: string, args: Record<string, unknown>) => Promise<ToolResult>;

const MAX_PAGES = 50;

/** Every spoken transcript entry of a day, in order, following the journal's pages. */
export async function readSolstoneDay(callTool: SolstoneCall, day: string): Promise<string[]> {
  const entries: string[] = [];
  let cursor: string | null = null;
  for (let pages = 0; pages < MAX_PAGES; pages++) {
    const result = await callTool('get_transcript', cursor ? { day, cursor } : { day });
    const text = (result.content ?? [])
      .map((c) => (c.type === 'text' ? (c.text ?? '') : ''))
      .join('');
    if (result.isError) throw new Error(`get_transcript failed: ${text.slice(0, 200)}`);
    const page = JSON.parse(text) as {
      segments?: { entries?: unknown[] }[];
      next_cursor?: string | null;
    };
    for (const segment of page.segments ?? []) {
      for (const entry of segment.entries ?? []) {
        if (typeof entry === 'string') entries.push(entry);
      }
    }
    cursor = page.next_cursor ?? null;
    if (!cursor) return entries;
  }
  throw new Error(`get_transcript returned more than ${MAX_PAGES} pages for ${day}`);
}
