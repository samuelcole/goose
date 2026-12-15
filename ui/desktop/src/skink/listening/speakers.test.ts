import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSpeakerLabeller, isNonSpeech, SPEAKER } from './speakers';
import type { SpokenLine } from '../ambient/types';

describe('isNonSpeech', () => {
  it.each([
    '',
    '   ',
    '[BLANK_AUDIO]',
    '(music)',
    '[Music] [Applause]',
    '...',
    'Thank you.',
    ' you ',
    'Click, click.',
    'Tick tock, tick.',
    'Tap tap tap.',
    'Um.',
    'Hmm, uh.',
    'Clicking.',
    "I'm going to use the same method as the previous one.",
    "Let's try to use the same method as before.",
    "I'm going to use the same tool to create a new layer.",
  ])('treats %j as not speech', (text) => expect(isNonSpeech(text)).toBe(true));

  it.each([
    'Thank you for sending the draft.',
    'We ship on Friday.',
    'No.',
    'Click the blue button.',
    'Um, I think so.',
    'Okay.',
    "Let's use the same method as before for the invoices.",
  ])('keeps %j', (text) => expect(isNonSpeech(text)).toBe(false));
});

describe('createSpeakerLabeller', () => {
  let lines: SpokenLine[];
  let labeller: ReturnType<typeof createSpeakerLabeller>;
  const t0 = Date.parse('2026-12-15T10:00:00Z');

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(t0);
    lines = [];
    labeller = createSpeakerLabeller({ onLine: (l) => lines.push(l), holdMs: 5_000 });
  });
  afterEach(() => {
    labeller.stop();
    vi.useRealTimers();
  });

  it('calls the mic "someone in the room" when there is no call', () => {
    labeller.add('mic', t0, 'Did you book the room?');
    expect(lines).toEqual([
      {
        at: new Date(t0).toISOString(),
        speaker: SPEAKER.room,
        isUser: false,
        text: 'Did you book the room?',
      },
    ]);
  });

  it('on a call, labels call audio as others and, after a short hold, the mic as the user', () => {
    labeller.add('call', t0, 'Can you send the draft?');
    labeller.add('mic', t0 + 2_000, "Sure, I'll send it tonight.");
    expect(lines.map((l) => l.speaker)).toEqual([SPEAKER.call]);
    vi.advanceTimersByTime(5_000);
    expect(lines.map((l) => [l.speaker, l.isUser])).toEqual([
      [SPEAKER.call, false],
      [SPEAKER.you, true],
    ]);
  });

  it('keeps the order things were said in when the call answers a held mic line', () => {
    labeller.add('call', t0 - 30_000, 'Morning.');
    labeller.add('mic', t0, 'Can you send the draft?');
    labeller.add('call', t0 + 2_000, 'Sure, tonight.');
    vi.advanceTimersByTime(7_000);
    expect(lines.map((l) => l.text)).toEqual([
      'Morning.',
      'Can you send the draft?',
      'Sure, tonight.',
    ]);
  });

  it('still hands over a call line held behind a mic line that turns out to be an echo', () => {
    labeller.add('call', t0 - 30_000, 'Morning.');
    labeller.add('mic', t0, 'Can you hear me now?');
    labeller.add('call', t0 + 500, 'Can you hear me now?');
    labeller.add('call', t0 + 3_000, 'Good.');
    vi.advanceTimersByTime(7_000);
    expect(lines.map((l) => l.text)).toEqual(['Morning.', 'Can you hear me now?', 'Good.']);
  });

  it('drops a mic line that is the call coming back through the speakers', () => {
    labeller.add('call', t0, 'Can you send the draft by Friday?');
    labeller.add('mic', t0 + 300, 'can you send the draft by friday');
    vi.advanceTimersByTime(5_000);
    expect(lines.map((l) => l.speaker)).toEqual([SPEAKER.call]);
  });

  it('drops the echo even when the call line is transcribed after the mic line', () => {
    labeller.add('call', t0 - 1_000, 'Hello?');
    labeller.add('mic', t0 + 300, 'Can you send the draft by Friday?');
    labeller.add('call', t0, 'Can you send the draft by Friday?');
    vi.advanceTimersByTime(5_000);
    expect(lines.map((l) => l.speaker)).toEqual([SPEAKER.call, SPEAKER.call]);
  });

  it('emits held mic lines when stopped', () => {
    labeller.add('call', t0, 'Hello?');
    labeller.add('mic', t0 + 1_000, 'Hi, can you hear me?');
    labeller.stop();
    expect(lines.map((l) => l.speaker)).toEqual([SPEAKER.call, SPEAKER.you]);
  });

  it('treats the call as over once it has been quiet for a while', () => {
    labeller.add('call', t0, 'Bye!');
    vi.advanceTimersByTime(3 * 60_000);
    labeller.add('mic', Date.now(), 'That went well.');
    expect(lines.at(-1)?.speaker).toBe(SPEAKER.room);
  });

  it('ignores non-speech', () => {
    labeller.add('mic', t0, '[BLANK_AUDIO]');
    expect(lines).toEqual([]);
  });
});
