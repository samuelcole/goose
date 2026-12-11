import { describe, expect, it, vi } from 'vitest';
import { createMeetingListener } from './listener';
import type { ConversationEvent } from './types';

const esc = (s: string) => s.replace(/([[\]():.,'!\\-])/g, '\\$1');
const startedAt = new Date(2026, 11, 11, 14, 0, 0);

function setup(days: string[][]) {
  const events: ConversationEvent[] = [];
  let call = 0;
  const readDay = vi.fn(async (_day: string) => days[Math.min(call++, days.length - 1)]);
  const listener = createMeetingListener({
    readDay,
    onEvent: (event) => events.push(event),
    now: () => startedAt,
    newId: () => 'meeting-1',
  });
  return { listener, events, readDay };
}

describe('createMeetingListener', () => {
  it('starts a conversation, passes on new lines as segments, and ends it on stop', async () => {
    const { listener, events, readDay } = setup([
      [esc('[14:00:03] Dana: hello')],
      [esc('[14:00:03] Dana: hello'), esc('[14:00:09] Sam (owner): hi')],
    ]);

    listener.start('Call with Dana');
    expect(events[0]).toEqual({
      type: 'conversation.started',
      conversation: {
        id: 'meeting-1',
        title: 'Call with Dana',
        startedAt: startedAt.toISOString(),
      },
    });

    await listener.poll();
    await listener.poll();
    await listener.stop();

    expect(readDay).toHaveBeenCalledWith('2026-12-11');
    expect(events.map((e) => e.type)).toEqual([
      'conversation.started',
      'conversation.segment',
      'conversation.segment',
      'conversation.ended',
    ]);
    const segments = events.flatMap((e) => (e.type === 'conversation.segment' ? [e.lines] : []));
    expect(segments.map((lines) => lines.map((l) => [l.index, l.text]))).toEqual([
      [[0, 'hello']],
      [[1, 'hi']],
    ]);
  });

  it('reads once more when stopping, so the last words count', async () => {
    const { listener, events } = setup([[], [esc('[14:02:00] Dana: last word')]]);
    listener.start('Call');
    await listener.poll();
    await listener.stop();
    expect(events.map((e) => e.type)).toEqual([
      'conversation.started',
      'conversation.segment',
      'conversation.ended',
    ]);
    const last = events[1];
    expect(last.type === 'conversation.segment' && last.lines[0].text).toBe('last word');
  });

  it('sends no segment when nothing new was said', async () => {
    const { listener, events } = setup([[]]);
    listener.start('Call');
    await listener.poll();
    expect(events.map((e) => e.type)).toEqual(['conversation.started']);
  });

  it('reports listening state, and ignores a poll or stop when not listening', async () => {
    const { listener, events, readDay } = setup([[]]);
    expect(listener.listening()).toBe(false);
    await listener.poll();
    await listener.stop();
    expect(readDay).not.toHaveBeenCalled();
    expect(events).toEqual([]);
    listener.start('Call');
    expect(listener.listening()).toBe(true);
    await listener.stop();
    expect(listener.listening()).toBe(false);
  });

  it('keeps listening when the journal can’t be read, and still ends cleanly', async () => {
    const events: ConversationEvent[] = [];
    const listener = createMeetingListener({
      readDay: async () => {
        throw new Error('journal unavailable');
      },
      onEvent: (event) => events.push(event),
      now: () => startedAt,
      newId: () => 'meeting-1',
    });
    listener.start('Call');
    await listener.poll();
    expect(listener.listening()).toBe(true);
    await listener.stop();
    expect(events.map((e) => e.type)).toEqual(['conversation.started', 'conversation.ended']);
  });
});
