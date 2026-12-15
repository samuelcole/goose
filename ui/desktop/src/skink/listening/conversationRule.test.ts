import { describe, expect, it } from 'vitest';
import { soundsLikeConversation } from './conversationRule';
import { SPEAKER } from './speakers';
import type { SpokenLine } from '../ambient/types';

const t0 = Date.parse('2026-12-15T10:00:00Z');
const said = (s: number, speaker: string): SpokenLine => ({
  at: new Date(t0 + s * 1000).toISOString(),
  speaker,
  isUser: speaker === SPEAKER.you,
  text: 'words',
});

describe('soundsLikeConversation', () => {
  it('counts a call with back and forth: two turns each way', () => {
    const call = [SPEAKER.you, SPEAKER.call, SPEAKER.you, SPEAKER.call, SPEAKER.you];
    expect(soundsLikeConversation(call.map((who, i) => said(i * 5, who)))).toBe(true);
    const fromCall = [SPEAKER.call, SPEAKER.you, SPEAKER.call, SPEAKER.you, SPEAKER.call];
    expect(soundsLikeConversation(fromCall.map((who, i) => said(i * 5, who)))).toBe(true);
  });

  it('does not count a stray exchange: the others, then the user, then the others', () => {
    expect(
      soundsLikeConversation([said(0, SPEAKER.call), said(5, SPEAKER.you), said(9, SPEAKER.call)])
    ).toBe(false);
    expect(
      soundsLikeConversation([
        said(0, SPEAKER.room),
        said(5, SPEAKER.call),
        ...Array.from({ length: 4 }, (_, i) => said(10 + i * 5, SPEAKER.you)),
      ])
    ).toBe(false);
  });

  it('does not count one command and one spoken reply, as with a voice tool', () => {
    expect(soundsLikeConversation([said(0, SPEAKER.you), said(4, SPEAKER.call)])).toBe(false);
  });

  it('does not count a few minutes of the user talking alone, as when dictating', () => {
    const dictation = Array.from({ length: 6 }, (_, i) => said(i * 20, SPEAKER.room));
    expect(soundsLikeConversation(dictation)).toBe(false);
  });

  it('counts a long stretch on the mic alone, as when people talk in a room', () => {
    const room = Array.from({ length: 20 }, (_, i) => said(i * 16, SPEAKER.room));
    expect(soundsLikeConversation(room)).toBe(true);
  });

  it('does not count a few minutes of someone near the mic', () => {
    const nearby = Array.from({ length: 13 }, (_, i) => said(i * 20, SPEAKER.room));
    expect(soundsLikeConversation(nearby)).toBe(false);
  });

  it('needs twenty lines from the mic alone, however long they run', () => {
    const sparse = Array.from({ length: 19 }, (_, i) => said(i * 30, SPEAKER.room));
    expect(soundsLikeConversation(sparse)).toBe(false);
  });

  it('needs five minutes from the mic alone, however many lines', () => {
    const quick = Array.from({ length: 30 }, (_, i) => said(i * 9, SPEAKER.room));
    expect(soundsLikeConversation(quick)).toBe(false);
  });

  it('never counts audio the computer plays with nobody on the mic, however long', () => {
    const video = Array.from({ length: 40 }, (_, i) => said(i * 15, SPEAKER.call));
    expect(soundsLikeConversation(video)).toBe(false);
  });

  it('needs both the length and the lines for the mic alone', () => {
    expect(
      soundsLikeConversation(Array.from({ length: 20 }, (_, i) => said(i * 5, SPEAKER.room)))
    ).toBe(false);
    expect(soundsLikeConversation([said(0, SPEAKER.room), said(300, SPEAKER.room)])).toBe(false);
  });
});
