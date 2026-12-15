import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createConversationKeeper, type HeardConversation } from './conversationKeeper';
import type { SpokenLine } from '../ambient/types';

const t0 = Date.parse('2026-12-15T10:00:00Z');
const line = (s: number, text: string, speaker = 'You', isUser = true): SpokenLine => ({
  at: new Date(t0 + s * 1000).toISOString(),
  speaker,
  isUser,
  text,
});

let retained: { at: string; lines: [number, number]; text: string }[];
let heard: HeardConversation[];
let complete: ReturnType<typeof vi.fn<(task: 'summarize', prompt: string) => Promise<string>>>;
let keeper: ReturnType<typeof createConversationKeeper>;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(t0);
  retained = [];
  heard = [];
  complete = vi.fn(
    async (_task: 'summarize', _prompt: string) =>
      '{"summary":"You agreed to send the draft tonight."}'
  );
  let n = 0;
  keeper = createConversationKeeper({
    retainConversation: async (at, conversation, text) => {
      retained.push({ at, lines: conversation.lines, text });
    },
    complete,
    onConversation: (c) => heard.push(c),
    newId: () => `c${++n}`,
    gapMs: 60_000,
    lagMs: 10_000,
    tickMs: 1_000,
    // These tests are about keeping and summarizing; which stretches count is tested below.
    isConversation: () => true,
  });
});
afterEach(() => {
  keeper.stop();
  vi.useRealTimers();
});

describe('createConversationKeeper', () => {
  it('reports the conversation going on, then its summary being written, then nothing once handed over', async () => {
    const progress: unknown[] = [];
    let release: (reply: string) => void = () => {};
    keeper.stop();
    keeper = createConversationKeeper({
      retainConversation: async () => undefined,
      complete: () => new Promise<string>((resolve) => (release = resolve)),
      onConversation: (c) => heard.push(c),
      onProgress: (p) => progress.push(p),
      newId: () => 'c1',
      gapMs: 60_000,
      lagMs: 10_000,
      tickMs: 1_000,
      isConversation: () => true,
    });
    keeper.take(line(0, 'Can you send the draft?', 'Others on the call', false));
    keeper.take(line(3, 'Sure, tonight.'));
    await vi.advanceTimersByTimeAsync(0);
    expect(progress.at(-1)).toMatchObject({ conversation: { id: 'c1' }, lines: 2, stage: 'going' });
    vi.setSystemTime(t0 + 3_000);
    await vi.advanceTimersByTimeAsync(75_000);
    expect(progress.at(-1)).toMatchObject({
      conversation: { id: 'c1' },
      lines: 2,
      stage: 'summarizing',
    });
    expect(heard).toHaveLength(0);
    release('{"summary":"Sent tonight."}');
    await vi.advanceTimersByTimeAsync(0);
    expect(heard).toHaveLength(1);
    expect(progress.at(-1)).toBeUndefined();
  });

  it('keeps what was said in memory as it comes, three lines at a time', async () => {
    keeper.take(line(0, 'Can you send the draft?', 'Others on the call', false));
    keeper.take(line(3, 'Sure.'));
    await vi.advanceTimersByTimeAsync(0);
    expect(retained).toEqual([]);
    keeper.take(line(5, 'Tonight works.'));
    await vi.advanceTimersByTimeAsync(0);
    expect(retained).toHaveLength(1);
    expect(retained[0].lines).toEqual([0, 2]);
    expect(retained[0].text).toContain('Others on the call: Can you send the draft?');
    expect(retained[0].text).toContain('The user: Sure.');
  });

  it('when the conversation goes quiet, keeps the rest, then summarizes it and hands it over', async () => {
    keeper.take(line(0, 'Can you send the draft?', 'Others on the call', false));
    keeper.take(line(3, 'Sure, tonight.'));
    vi.setSystemTime(t0 + 3_000);
    await vi.advanceTimersByTimeAsync(75_000);
    expect(retained.map((r) => r.lines)).toEqual([
      [0, 1],
      [0, 1],
    ]);
    expect(retained[1].text).toMatch(/^Summary of /);
    expect(heard).toHaveLength(1);
    expect(heard[0]).toMatchObject({
      conversation: { id: 'c1' },
      summary: 'You agreed to send the draft tonight.',
      lines: [{ text: 'Can you send the draft?' }, { text: 'Sure, tonight.' }],
    });
    expect(complete).toHaveBeenCalledWith('summarize', expect.stringContaining('Sure, tonight.'));
  });

  it('hands the conversation over without a summary when the model stays silent', async () => {
    complete.mockResolvedValue('');
    keeper.take(line(0, 'Hello?'));
    keeper.stop();
    await vi.advanceTimersByTimeAsync(0);
    expect(heard).toHaveLength(1);
    expect(heard[0].summary).toBeUndefined();
  });

  it('still summarizes and hands over a conversation when keeping a memory fails', async () => {
    const errors: unknown[] = [];
    keeper.stop();
    keeper = createConversationKeeper({
      retainConversation: async () => {
        throw new Error('memory unavailable');
      },
      complete,
      onConversation: (c) => heard.push(c),
      onError: (e) => errors.push(e),
      newId: () => 'c9',
      isConversation: () => true,
    });
    keeper.take(line(0, 'One.'));
    keeper.take(line(1, 'Two.'));
    keeper.take(line(2, 'Three.'));
    keeper.take(line(3, 'Four.'));
    keeper.stop();
    await vi.advanceTimersByTimeAsync(0);
    expect(heard.map((h) => [h.conversation.id, h.lines.length])).toEqual([['c9', 4]]);
    expect(errors.length).toBeGreaterThan(0);
  });

  it('ends the conversation going on when stopped', async () => {
    keeper.take(line(0, 'One thing before we go.'));
    keeper.stop();
    await vi.advanceTimersByTimeAsync(0);
    expect(heard.map((h) => h.conversation.id)).toEqual(['c1']);
    expect(retained[0].lines).toEqual([0, 0]);
  });

  it('starts a new conversation after a long silence', async () => {
    keeper.take(line(0, 'First.'));
    keeper.take(line(200, 'Second, much later.'));
    keeper.stop();
    await vi.advanceTimersByTimeAsync(0);
    expect(heard.map((h) => h.conversation.id)).toEqual(['c1', 'c2']);
  });
});

describe('createConversationKeeper, with what counts as a conversation', () => {
  it('keeps nothing, and hands nothing over, for a stretch that is not a conversation', async () => {
    const kept: string[] = [];
    const handed: HeardConversation[] = [];
    const k = createConversationKeeper({
      retainConversation: async (_at, _c, text) => {
        kept.push(text);
      },
      complete,
      onConversation: (c) => handed.push(c),
      gapMs: 60_000,
      lagMs: 10_000,
      tickMs: 1_000,
    });
    for (let i = 0; i < 4; i++)
      k.take(line(i * 5, 'Open my calendar.', 'Someone in the room', false));
    vi.setSystemTime(t0 + 15_000);
    await vi.advanceTimersByTimeAsync(80_000);
    k.stop();
    expect(kept).toEqual([]);
    expect(handed).toEqual([]);
    expect(complete).not.toHaveBeenCalled();
  });

  it('holds what was said until the stretch counts, then keeps all of it', async () => {
    const kept: [number, number][] = [];
    const k = createConversationKeeper({
      retainConversation: async (_at, c) => {
        kept.push(c.lines);
      },
      complete,
      onConversation: () => {},
      gapMs: 60_000,
      lagMs: 10_000,
      tickMs: 1_000,
    });
    k.take(line(0, 'Can you hear me?', 'Others on the call', false));
    k.take(line(2, 'Hello?'));
    k.take(line(4, 'Yes, we can.', 'Others on the call', false));
    await vi.advanceTimersByTimeAsync(0);
    expect(kept).toEqual([]);
    k.take(line(6, 'Good. So, the budget.'));
    k.take(line(8, 'Right.', 'Others on the call', false));
    await vi.advanceTimersByTimeAsync(0);
    expect(kept).toEqual([[0, 2]]);
    k.stop();
    await vi.advanceTimersByTimeAsync(0);
    // At the end, the rest is kept, then the summary of all five lines.
    expect(kept).toEqual([
      [0, 2],
      [3, 4],
      [0, 4],
    ]);
  });
});
