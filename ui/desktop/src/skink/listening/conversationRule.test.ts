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
  it('counts a call with back and forth: the user, the others, the user again', () => {
    expect(
      soundsLikeConversation([said(0, SPEAKER.you), said(5, SPEAKER.call), said(9, SPEAKER.you)])
    ).toBe(true);
    expect(
      soundsLikeConversation([said(0, SPEAKER.call), said(5, SPEAKER.you), said(9, SPEAKER.call)])
    ).toBe(true);
  });

  it('does not count one command and one spoken reply, as with a voice tool', () => {
    expect(soundsLikeConversation([said(0, SPEAKER.you), said(4, SPEAKER.call)])).toBe(false);
  });

  it('does not count a few minutes of the user talking alone, as when dictating', () => {
    const dictation = Array.from({ length: 6 }, (_, i) => said(i * 20, SPEAKER.room));
    expect(soundsLikeConversation(dictation)).toBe(false);
  });

  it('counts a long stretch on the mic alone, as when people talk in a room', () => {
    const room = Array.from({ length: 8 }, (_, i) => said(i * 18, SPEAKER.room));
    expect(soundsLikeConversation(room)).toBe(true);
  });

  it('never counts audio the computer plays with nobody on the mic, however long', () => {
    const video = Array.from({ length: 40 }, (_, i) => said(i * 15, SPEAKER.call));
    expect(soundsLikeConversation(video)).toBe(false);
  });

  it('needs both the length and the lines for the mic alone', () => {
    expect(
      soundsLikeConversation(Array.from({ length: 8 }, (_, i) => said(i * 5, SPEAKER.room)))
    ).toBe(false);
    expect(soundsLikeConversation([said(0, SPEAKER.room), said(300, SPEAKER.room)])).toBe(false);
  });
});
