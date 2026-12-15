// Reads a model's reply as a verdict. Anything that isn't exactly the shape
// asked for is silence: a confused or manipulated model says nothing.
import type { JudgeVerdict, ReflectionVerdict } from './types';

function parseObject(text: string): Record<string, unknown> | undefined {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return undefined;
  try {
    const value: unknown = JSON.parse(text.slice(start, end + 1));
    return value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

export function parseJudgeVerdict(text: string): JudgeVerdict {
  const value = parseObject(text);
  if (value?.action !== 'surface') return { action: 'none' };
  const { memory, note } = value;
  if (!Number.isInteger(memory) || typeof note !== 'string' || !note.trim())
    return { action: 'none' };
  return { action: 'surface', memory: memory as number, note };
}

export function parseReflectionVerdict(text: string): ReflectionVerdict {
  const value = parseObject(text);
  if (value?.action !== 'surface') return { action: 'none' };
  const { memories, note } = value;
  if (!Array.isArray(memories) || !memories.every(Number.isInteger) || memories.length === 0)
    return { action: 'none' };
  if (typeof note !== 'string' || !note.trim()) return { action: 'none' };
  return { action: 'surface', memories: memories as number[], note };
}

export type GroundedReflectionVerdict =
  | { action: 'none' }
  | {
      action: 'surface';
      memories: number[];
      note: string;
      about: string;
      now: string;
      before: string;
    };

// Quotes are matched loosely (case, quote marks, spacing) but must be long
// enough to mean something: a model can't ground a link on "the".
const MIN_QUOTE_CHARS = 12;

function normalize(text: string): string {
  // The model saw `<` and `>` escaped (prompts.ts), so a faithful quote may carry the escape.
  return text
    .replace(/\\u003c/gi, '<')
    .replace(/\\u003e/gi, '>')
    .toLowerCase()
    .replace(/[‘’“”'"`]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

// A model often quotes several lines at once, each with its speaker's name
// ("Dana: … The user: …"). Each piece must be in one source; at least one
// must be long enough to mean something.
const SPEAKER_LABEL = /(?:^|\s)[\p{L}][\p{L} .'\u2019()-]{0,40}:\s+/u;

function quoted(quote: unknown, sources: string[]): quote is string {
  if (typeof quote !== 'string') return false;
  const pieces = quote
    .split(new RegExp(SPEAKER_LABEL.source, 'gu'))
    .map(normalize)
    .filter((p) => p.length > 0);
  const found = (p: string) => sources.some((s) => normalize(s).includes(p));
  return (
    pieces.length > 0 && pieces.some((p) => p.length >= MIN_QUOTE_CHARS) && pieces.every(found)
  );
}

/**
 * The stricter reflection: besides the plain verdict, the model names what
 * both sides are about and quotes each. A quote it can't point to, in the
 * transcript or in a memory it cites, makes the verdict silence.
 */
export function parseGroundedReflectionVerdict(
  text: string,
  lines: { text: string }[],
  related: { content: string }[]
): GroundedReflectionVerdict {
  const verdict = parseReflectionVerdict(text);
  if (verdict.action !== 'surface') return { action: 'none' };
  const { about, now, before } = parseObject(text) ?? {};
  if (typeof about !== 'string' || !about.trim()) return { action: 'none' };
  const cited = verdict.memories.map((i) => related[i]?.content).filter((c): c is string => !!c);
  if (
    !quoted(
      now,
      lines.map((l) => l.text)
    ) ||
    !quoted(before, cited)
  )
    return { action: 'none' };
  return { ...verdict, about, now, before };
}

/** The second opinion on a reflection: only an explicit {"same":true} lets it through. */
export function parseConnectionCheck(text: string): boolean {
  return parseObject(text)?.same === true;
}

export interface SummaryPart {
  topic?: string;
  points: string[];
  nextSteps: { who: 'you' | 'others' | 'unclear'; what: string }[];
}

/** A part's summary; a plain {"summary"} reply counts as one point. */
export function parseSummaryPart(text: string): SummaryPart | undefined {
  const reply = parseObject(text);
  if (!reply) return undefined;
  const words = (value: unknown) =>
    typeof value === 'string' && value.trim() ? value.trim() : undefined;
  const points = (Array.isArray(reply.points) ? reply.points : [reply.summary])
    .map(words)
    .filter((point): point is string => point !== undefined);
  const nextSteps = (Array.isArray(reply.nextSteps) ? reply.nextSteps : []).flatMap((step) => {
    const what = words(step?.what);
    if (!what) return [];
    const who: SummaryPart['nextSteps'][number]['who'] =
      step.who === 'you' || step.who === 'others' ? step.who : 'unclear';
    return [{ who, what }];
  });
  if (points.length === 0 && nextSteps.length === 0) return undefined;
  return { topic: words(reply.topic), points, nextSteps };
}

export function parseSummary(text: string): string | undefined {
  const summary = parseObject(text)?.summary;
  return typeof summary === 'string' && summary.trim() ? summary.trim() : undefined;
}
