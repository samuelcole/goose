import { describe, expect, it, vi } from 'vitest';
import { parseEntry, createTranscriptCursor, readSolstoneDay } from './solstone';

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
  });

  it('keeps a line the journal couldn’t attribute to anyone', () => {
    // Solstone sometimes writes whole stretches with no speaker label; dropping
    // them looked like silence and split one meeting in two.
    expect(parseEntry(esc('[14:05:09] no speaker here'), '2026-12-11')).toEqual({
      at: new Date(2026, 11, 11, 14, 5, 9).toISOString(),
      speaker: 'Unknown speaker',
      isUser: false,
      text: 'no speaker here',
    });
    expect(parseEntry(esc('[14:05:09]  '), '2026-12-11')).toBeNull();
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

describe('readSolstoneDay', () => {
  const page = (entries: string[][], next_cursor: string | null) => ({
    content: [
      {
        type: 'text',
        text: JSON.stringify({
          segments: entries.map((e, i) => ({
            date: '20261211',
            time: `14:${i}0-14:${i}5`,
            entries: e,
          })),
          next_cursor,
        }),
      },
    ],
  });

  it('reads every page of the day, in order', async () => {
    const callTool = vi
      .fn()
      .mockResolvedValueOnce(page([['a1', 'a2'], ['b1']], 'c2'))
      .mockResolvedValueOnce(page([['c1']], null));
    expect(await readSolstoneDay(callTool, '2026-12-11')).toEqual(['a1', 'a2', 'b1', 'c1']);
    expect(callTool).toHaveBeenNthCalledWith(1, 'get_transcript', { day: '2026-12-11' });
    expect(callTool).toHaveBeenNthCalledWith(2, 'get_transcript', {
      day: '2026-12-11',
      cursor: 'c2',
    });
  });

  it('fails on an error result or an unreadable reply, rather than reading nothing', async () => {
    await expect(
      readSolstoneDay(
        async () => ({ isError: true, content: [{ type: 'text', text: 'no' }] }),
        '2026-12-11'
      )
    ).rejects.toThrow();
    await expect(
      readSolstoneDay(async () => ({ content: [{ type: 'text', text: 'not json' }] }), '2026-12-11')
    ).rejects.toThrow();
  });

  it('stops after a bounded number of pages', async () => {
    const callTool = vi.fn(async () => page([['x']], 'again'));
    await expect(readSolstoneDay(callTool, '2026-12-11')).rejects.toThrow(/pages/);
    expect(callTool.mock.calls.length).toBeLessThanOrEqual(50);
  });
});
