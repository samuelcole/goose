import { describe, expect, it } from 'vitest';
import { parseEntry, createTranscriptCursor } from './solstone';

// Solstone escapes markdown punctuation in transcript entries.
const esc = (s: string) => s.replace(/([[\]():.,'!\\-])/g, '\\$1');

describe('parseEntry', () => {
  it('reads the time, speaker and text of a spoken line, marking the owner as the user', () => {
    const line = parseEntry(esc('[14:05:09] Dana Ruiz: Can we do it live?'), '2026-12-11');
    expect(line).toEqual({
      at: new Date(2026, 11, 11, 14, 5, 9).toISOString(),
      speaker: 'Dana Ruiz',
      isUser: false,
      text: 'Can we do it live?',
    });
    expect(parseEntry(esc('[14:05:20] Sam (owner): Sure: why not.'), '20261211')).toMatchObject({
      speaker: 'Sam',
      isUser: true,
      text: 'Sure: why not.',
    });
  });

  it('skips lines without a time or a speaker', () => {
    expect(parseEntry('untimed words', '2026-12-11')).toBeNull();
    expect(parseEntry(esc('[14:05:09] no speaker here'), '2026-12-11')).toBeNull();
  });
});

describe('createTranscriptCursor', () => {
  const day = '2026-12-11';
  const start = new Date(2026, 11, 11, 14, 0, 0).toISOString();

  it('returns only lines said after listening started, each once, numbered in order', () => {
    const cursor = createTranscriptCursor(day, start);
    const first = cursor.take([
      esc('[13:59:59] A: before'),
      esc('[14:00:01] A: one'),
      esc('[14:00:05] Sam (owner): two'),
    ]);
    expect(first.map((l) => [l.index, l.text])).toEqual([
      [0, 'one'],
      [1, 'two'],
    ]);

    const second = cursor.take([
      esc('[14:00:01] A: one'),
      esc('[14:00:05] Sam (owner): two'),
      esc('[14:01:00] B: three'),
    ]);
    expect(second.map((l) => [l.index, l.text])).toEqual([[2, 'three']]);
    expect(cursor.take([])).toEqual([]);
  });

  it('keeps a line repeated at a different time', () => {
    const cursor = createTranscriptCursor(day, start);
    const lines = cursor.take([esc('[14:00:01] A: yes'), esc('[14:00:09] A: yes')]);
    expect(lines).toHaveLength(2);
  });
});
