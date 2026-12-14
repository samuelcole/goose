import { describe, expect, it } from 'vitest';
import { createConversationFollower } from './follower';
import type { ConversationEvent } from './types';

const esc = (s: string) => s.replace(/([[\]():.,'!\\-])/g, '\\$1');
const at = (h: number, m: number, s = 0) => new Date(2026, 11, 14, h, m, s);

function setup(since: Date) {
  let entries: string[] = [];
  let clock = since;
  let ids = 0;
  const events: ConversationEvent[] = [];
  const follower = createConversationFollower({
    readDay: async () => entries,
    onEvent: (e) => events.push(e),
    now: () => clock,
    newId: () => `c${ids++}`,
    gapMs: 5 * 60_000,
    lagMs: 7 * 60_000,
  });
  follower.start(since);
  return {
    follower,
    events,
    say(...lines: string[]) {
      entries = [...entries, ...lines.map(esc)];
    },
    at(time: Date) {
      clock = time;
    },
    types: () => events.map((e) => `${e.type.replace('conversation.', '')}:${e.conversation.id}`),
  };
}

describe('createConversationFollower', () => {
  it('starts a conversation at the first speech, titled by its time', async () => {
    const t = setup(at(10, 0));
    t.say('[10:05:00] Speaker 1: hello', '[10:05:10] Speaker 2: hi');
    t.at(at(10, 12));
    await t.follower.poll();
    expect(t.types()).toEqual(['started:c0', 'segment:c0']);
    const started = t.events[0];
    expect(started.type === 'conversation.started' && started.conversation).toEqual({
      id: 'c0',
      title: 'Conversation at 10:05 AM',
      startedAt: at(10, 5).toISOString(),
    });
    const segment = t.events[1];
    expect(segment.type === 'conversation.segment' && segment.lines.map((l) => l.index)).toEqual([
      0, 1,
    ]);
  });

  it('splits two meetings at a gap in speech, numbering each from 0', async () => {
    const t = setup(at(10, 0));
    t.say('[10:05:00] Speaker 1: first meeting', '[10:09:00] Speaker 1: still first');
    t.say('[11:01:00] Speaker 3: second meeting', '[11:02:00] Speaker 3: more');
    t.at(at(11, 10));
    await t.follower.poll();
    expect(t.types()).toEqual(['started:c0', 'segment:c0', 'ended:c0', 'started:c1', 'segment:c1']);
    const second = t.events[4];
    expect(second.type === 'conversation.segment' && second.lines.map((l) => l.index)).toEqual([
      0, 1,
    ]);
  });

  it('ends a conversation once it has been quiet past the gap and the transcription lag', async () => {
    const t = setup(at(10, 0));
    t.say('[10:05:00] Speaker 1: hello');
    t.at(at(10, 10));
    await t.follower.poll();
    t.at(at(10, 16)); // 11 minutes after the last line: could still be transcribing
    await t.follower.poll();
    expect(t.types()).toEqual(['started:c0', 'segment:c0']);
    t.at(at(10, 17, 1)); // past gap + lag
    await t.follower.poll();
    expect(t.types()).toEqual(['started:c0', 'segment:c0', 'ended:c0']);
  });

  it('picks a conversation back up when the transcript was only running late', async () => {
    const t = setup(at(11, 0));
    t.say('[11:20:00] Speaker 1: meeting under way', '[11:24:00] Speaker 2: still going');
    t.at(at(11, 36, 1)); // the journal has fallen past gap + lag behind
    await t.follower.poll();
    expect(t.types()).toEqual(['started:c0', 'segment:c0', 'ended:c0']);
    t.say('[11:26:00] Speaker 1: no break at all', '[11:29:00] Speaker 3: wrapping up');
    t.at(at(11, 40));
    await t.follower.poll();
    expect(t.types()).toEqual(['started:c0', 'segment:c0', 'ended:c0', 'started:c0', 'segment:c0']);
    const resumed = t.events[3];
    expect(resumed.type === 'conversation.started' && resumed.conversation.title).toBe(
      'Conversation at 11:20 AM'
    );
    const more = t.events[4];
    expect(more.type === 'conversation.segment' && more.lines.map((l) => l.index)).toEqual([2, 3]);
  });

  it('starts a new conversation after a real gap, even once the last one ended', async () => {
    const t = setup(at(10, 0));
    t.say('[10:05:00] Speaker 1: first');
    t.at(at(10, 20));
    await t.follower.poll();
    t.say('[10:11:00] Speaker 1: later, after a break');
    t.at(at(10, 22));
    await t.follower.poll();
    expect(t.types()).toEqual(['started:c0', 'segment:c0', 'ended:c0', 'started:c1', 'segment:c1']);
  });

  it('ignores what was said before it started following', async () => {
    const t = setup(at(10, 30));
    t.say('[10:05:00] Speaker 1: before', '[10:31:00] Speaker 1: after');
    t.at(at(10, 35));
    await t.follower.poll();
    const segment = t.events[1];
    expect(segment.type === 'conversation.segment' && segment.lines.map((l) => l.text)).toEqual([
      'after',
    ]);
  });

  it('ends the current conversation when paused, and reads nothing after', async () => {
    const t = setup(at(10, 0));
    t.say('[10:05:00] Speaker 1: hello');
    t.at(at(10, 8));
    await t.follower.poll();
    await t.follower.pause();
    expect(t.types()).toEqual(['started:c0', 'segment:c0', 'ended:c0']);
    expect(t.follower.following()).toBe(false);
    t.say('[10:09:00] Speaker 1: not heard');
    await t.follower.poll();
    expect(t.events).toHaveLength(3);
  });

  it('keeps following when the journal can’t be read', async () => {
    let fail = true;
    const events: ConversationEvent[] = [];
    const follower = createConversationFollower({
      readDay: async () => {
        if (fail) throw new Error('down');
        return [esc('[10:05:00] Speaker 1: back')];
      },
      onEvent: (e) => events.push(e),
      now: () => at(10, 6),
      newId: () => 'c0',
    });
    follower.start(at(10, 0));
    await follower.poll();
    expect(follower.following()).toBe(true);
    fail = false;
    await follower.poll();
    expect(events.map((e) => e.type)).toEqual(['conversation.started', 'conversation.segment']);
  });
});
