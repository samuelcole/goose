// Reading a Solstone journal's spoken transcript (SKK-166). Solstone records
// and transcribes; Skink only reads what it wrote, through the journal's MCP
// server, and treats every word as untrusted data.

import type { TranscriptLine } from './types';

type SpokenLine = Omit<TranscriptLine, 'index'>;

const ENTRY = /^\[(\d{2}):(\d{2}):(\d{2})\]\s+(.+?)(\s+\(owner\))?:\s+(.*)$/s;

/** Solstone escapes markdown punctuation in each entry with a backslash. */
function unescapeMarkdown(text: string): string {
  return text.replace(/\\(.)/gs, '$1');
}

function dayParts(day: string): [number, number, number] | null {
  const match = /^(\d{4})-?(\d{2})-?(\d{2})$/.exec(day);
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}

/** One transcript entry, as `[HH:MM:SS] Speaker (owner): text` in the owner's time zone. */
export function parseEntry(entry: string, day: string): SpokenLine | null {
  const date = dayParts(day);
  const match = ENTRY.exec(unescapeMarkdown(entry).trim());
  if (!date || !match) return null;
  const [, hh, mm, ss, speaker, owner, text] = match;
  if (!text.trim()) return null;
  const at = new Date(date[0], date[1] - 1, date[2], Number(hh), Number(mm), Number(ss));
  return { at: at.toISOString(), speaker: speaker.trim(), isUser: !!owner, text: text.trim() };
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
