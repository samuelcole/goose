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

export function parseSummary(text: string): string | undefined {
  const summary = parseObject(text)?.summary;
  return typeof summary === 'string' && summary.trim() ? summary.trim() : undefined;
}
