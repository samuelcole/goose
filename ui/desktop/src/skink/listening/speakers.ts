// Who said a line, from where its audio came. On a call the mic is the user
// and the call audio is everyone else, with no voice training. Without a
// call, everyone in the room shares the mic, so those lines stay unlabelled.

import type { SpokenLine } from '../ambient/types';

export type AudioSource = 'mic' | 'call';

export const SPEAKER = {
  you: 'You',
  call: 'Others on the call',
  room: 'Someone in the room',
} as const;

// Whisper writes these for noise or silence: its training audio was full of
// captions like them. A real "Thank you." on its own is lost too, which is
// cheaper than notes about thanks nobody gave.
const HALLUCINATIONS = new Set([
  'you',
  'thank you',
  'thanks',
  'thanks for watching',
  'thank you for watching',
  'subtitles by the amara org community',
  // Heard in real meetings, over typing and near-silence.
  'i m going to use the same method as the previous one',
  'let s try to use the same method as before',
  'i m going to use the same tool to create a new layer',
]);

const normalize = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

// What Whisper writes for typing, tapping and other sounds, and for fillers
// said alone. A line made only of these isn't anything anyone said.
const SOUND_WORDS = new Set(
  'click clicks clicking clack tick ticks ticking tock tap taps tapping knock knocks knocking beep beeps ding bang thud buzz whoosh um uh uhm hmm mm mhm ah oh'.split(
    ' '
  )
);

/** True for a transcription with no words in it: silence, noise or Whisper's stock captions. */
export function isNonSpeech(text: string): boolean {
  const words = normalize(text.replace(/\[[^\]]*\]|\([^)]*\)/g, ' '));
  return (
    words === '' ||
    HALLUCINATIONS.has(words) ||
    words.split(' ').every((word) => SOUND_WORDS.has(word))
  );
}

/** Whether a mic line is the call's own audio, picked up from the speakers. */
function sameWords(a: string, b: string): boolean {
  if (a === b) return true;
  const as = new Set(a.split(' '));
  const bs = new Set(b.split(' '));
  const shorter = Math.min(as.size, bs.size);
  if (shorter < 3) return false;
  let shared = 0;
  for (const word of as) if (bs.has(word)) shared++;
  return shared / shorter >= 0.6;
}

export interface SpeakerLabellerOptions {
  onLine: (line: SpokenLine) => void;
  /** How long a mic line waits for call lines it may echo. */
  holdMs?: number;
  /** Call audio this recent means a call is on. */
  callWindowMs?: number;
  /** How far apart in time an echo and its call line may start. */
  echoWindowMs?: number;
}

interface Held {
  at: number;
  text: string;
  words: string;
  timer: ReturnType<typeof setTimeout>;
}

export function createSpeakerLabeller({
  onLine,
  holdMs = 6_000,
  callWindowMs = 2 * 60_000,
  echoWindowMs = 8_000,
}: SpeakerLabellerOptions) {
  let lastCallAt = -Infinity;
  let recentCall: { at: number; words: string }[] = [];
  const held = new Set<Held>();
  // Lines wait here behind any earlier mic line still held, so they come out
  // in the order they were said.
  let waiting: SpokenLine[] = [];

  const flush = () => {
    const firstHeld = Math.min(...[...held].map((h) => h.at));
    waiting.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    const ready = waiting.filter((line) => Date.parse(line.at) < firstHeld);
    waiting = waiting.filter((line) => Date.parse(line.at) >= firstHeld);
    for (const line of ready) onLine(line);
  };

  const emit = (at: number, speaker: string, isUser: boolean, text: string) => {
    waiting.push({ at: new Date(at).toISOString(), speaker, isUser, text });
    flush();
  };

  const echoes = (at: number, words: string) =>
    recentCall.some((c) => Math.abs(c.at - at) <= echoWindowMs && sameWords(c.words, words));

  const release = (h: Held) => {
    clearTimeout(h.timer);
    held.delete(h);
    if (echoes(h.at, h.words)) flush();
    else emit(h.at, SPEAKER.you, true, h.text);
  };

  return {
    add(source: AudioSource, at: number, text: string) {
      if (isNonSpeech(text)) return;
      const words = normalize(text);

      if (source === 'call') {
        lastCallAt = Math.max(lastCallAt, at);
        recentCall = recentCall.filter((c) => at - c.at <= echoWindowMs * 2);
        recentCall.push({ at, words });
        for (const h of held) {
          if (Math.abs(h.at - at) <= echoWindowMs && sameWords(words, h.words)) {
            clearTimeout(h.timer);
            held.delete(h);
          }
        }
        emit(at, SPEAKER.call, false, text.trim());
        return;
      }

      if (at - lastCallAt > callWindowMs) {
        emit(at, SPEAKER.room, false, text.trim());
        return;
      }
      if (echoes(at, words)) return;
      const h: Held = { at, text: text.trim(), words, timer: setTimeout(() => release(h), holdMs) };
      held.add(h);
    },

    /** Hands over held mic lines, e.g. when listening stops. */
    stop() {
      for (const h of [...held]) release(h);
    },
  };
}
