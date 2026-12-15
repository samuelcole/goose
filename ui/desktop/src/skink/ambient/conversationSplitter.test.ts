import { describe, expect, it } from 'vitest';
import { createConversationSplitter } from './conversationSplitter';
import type { ConversationEvent, SpokenLine } from './types';

const at = (h: number, m: number, s = 0) => new Date(2026, 11, 14, h, m, s);
const line = (
  h: number,
  m: number,
  s: number,
  text: string,
  speaker = 'Speaker 1'
): SpokenLine => ({
  at: at(h, m, s).toISOString(),
  speaker,
  isUser: false,
  text,
});

function setup() {
  let clock = at(10, 0);
  let ids = 0;
  const events: ConversationEvent[] = [];
  const splitter = createConversationSplitter({
    onEvent: (e) => events.push(e),
    now: () => clock,
    newId: () => `c${ids++}`,
    gapMs: 5 * 60_000,
    lagMs: 7 * 60_000,
  });
  return {
    splitter,
    events,
    at(time: Date) {
      clock = time;
    },
    types: () => events.map((e) => `${e.type.replace('conversation.', '')}:${e.conversation.id}`),
  };
}

describe('createConversationSplitter', () => {
  it('starts a conversation at the first speech, titled by its time', () => {
    const t = setup();
    t.splitter.take([line(10, 5, 0, 'hello'), line(10, 5, 10, 'hi', 'Speaker 2')]);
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
    expect(t.splitter.current()?.id).toBe('c0');
  });

  it('splits two conversations at a gap in speech, numbering each from 0', () => {
    const t = setup();
    t.splitter.take([
      line(10, 5, 0, 'first meeting'),
      line(10, 9, 0, 'still first'),
      line(11, 1, 0, 'second meeting', 'Speaker 3'),
      line(11, 2, 0, 'more', 'Speaker 3'),
    ]);
    expect(t.types()).toEqual(['started:c0', 'segment:c0', 'ended:c0', 'started:c1', 'segment:c1']);
    const second = t.events[4];
    expect(second.type === 'conversation.segment' && second.lines.map((l) => l.index)).toEqual([
      0, 1,
    ]);
    const ended = t.events[2];
    expect(ended.type === 'conversation.ended' && ended.endedAt).toBe(at(10, 9).toISOString());
  });

  it('ends a conversation once it has been quiet past the gap and the transcription lag', () => {
    const t = setup();
    t.splitter.take([line(10, 5, 0, 'hello')]);
    t.at(at(10, 16)); // 11 minutes after the last line: could still be transcribing
    t.splitter.tick();
    expect(t.types()).toEqual(['started:c0', 'segment:c0']);
    t.at(at(10, 17, 1)); // past gap + lag
    t.splitter.tick();
    expect(t.types()).toEqual(['started:c0', 'segment:c0', 'ended:c0']);
    expect(t.splitter.current()).toBeNull();
  });

  it('picks a conversation back up when the transcript was only running late', () => {
    const t = setup();
    t.splitter.take([line(11, 20, 0, 'meeting under way'), line(11, 24, 0, 'still going')]);
    t.at(at(11, 36, 1)); // the transcript has fallen past gap + lag behind
    t.splitter.tick();
    expect(t.types()).toEqual(['started:c0', 'segment:c0', 'ended:c0']);
    t.splitter.take([line(11, 26, 0, 'no break at all'), line(11, 29, 0, 'wrapping up')]);
    expect(t.types()).toEqual(['started:c0', 'segment:c0', 'ended:c0', 'started:c0', 'segment:c0']);
    const resumed = t.events[3];
    expect(resumed.type === 'conversation.started' && resumed.conversation.title).toBe(
      'Conversation at 11:20 AM'
    );
    const more = t.events[4];
    expect(more.type === 'conversation.segment' && more.lines.map((l) => l.index)).toEqual([2, 3]);
  });

  it('starts a new conversation after a real gap, even once the last one ended', () => {
    const t = setup();
    t.splitter.take([line(10, 5, 0, 'first')]);
    t.at(at(10, 20));
    t.splitter.tick();
    t.splitter.take([line(10, 11, 0, 'later, after a break')]);
    expect(t.types()).toEqual(['started:c0', 'segment:c0', 'ended:c0', 'started:c1', 'segment:c1']);
  });

  it('keeps time from the latest line when a transcriber delivers one late', () => {
    const t = setup();
    t.splitter.take([line(10, 10, 0, 'latest'), line(10, 5, 0, 'said earlier, delivered late')]);
    t.splitter.take([line(10, 14, 0, 'four minutes after the latest')]);
    expect(t.types()).toEqual(['started:c0', 'segment:c0', 'segment:c0']);
    t.at(at(10, 22, 1)); // just under gap + lag after 10:10
    t.splitter.tick();
    expect(t.splitter.current()?.id).toBe('c0');
  });

  it('ends the current conversation when stopped, and forgets it', () => {
    const t = setup();
    t.splitter.take([line(10, 5, 0, 'hello')]);
    t.splitter.stop();
    expect(t.types()).toEqual(['started:c0', 'segment:c0', 'ended:c0']);
    t.splitter.take([line(10, 6, 0, 'a new conversation, not the old one')]);
    expect(t.types()).toEqual(['started:c0', 'segment:c0', 'ended:c0', 'started:c1', 'segment:c1']);
  });

  it('says where to read again from after a restart, so nothing unsaved is missed', () => {
    const t = setup();
    expect(t.splitter.resumePoint()).toBeNull();
    t.splitter.take([line(10, 5, 0, 'hello'), line(10, 6, 0, 'still here')]);
    expect(t.splitter.resumePoint()).toEqual(at(10, 5));
    t.at(at(10, 30));
    t.splitter.tick();
    expect(t.splitter.resumePoint()).toEqual(at(10, 6, 1));
  });
});
