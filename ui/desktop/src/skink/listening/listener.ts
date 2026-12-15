// Listening (SKK-264): the mic and the call's audio are each cut into
// phrases at the pauses, transcribed one at a time by goose on this computer,
// and labelled by where they came from. No audio is kept: a phrase lives
// only until its words are back.

import type { SpokenLine } from '../ambient/types';
import { createPhraseCutter } from './phrases';
import { createSpeakerLabeller, type AudioSource } from './speakers';
import { createTranscriber, type TranscriptionTiming } from './transcriber';

export const SAMPLE_RATE = 16_000;

/** Starts one source's 16 kHz mono samples; resolves to what closes it. */
export type OpenSource = (
  source: AudioSource,
  onChunk: (samples: Float32Array) => void
) => Promise<() => void>;

export interface ListenerDeps {
  openSource: OpenSource;
  transcribe: (wavBase64: string) => Promise<string>;
  onLine: (line: SpokenLine) => void;
  onTiming?: (timing: TranscriptionTiming) => void;
  onError?: (error: unknown) => void;
  now?: () => number;
  /** Mic phrases to leave out, such as those said while Skink's own dictation records. */
  skipMic?: (startedAt: number, endedAt: number) => boolean;
}

export function createListener({
  openSource,
  transcribe,
  onLine,
  onTiming,
  onError,
  now = Date.now,
  skipMic = () => false,
}: ListenerDeps) {
  const labeller = createSpeakerLabeller({ onLine });
  const transcriber = createTranscriber({
    transcribe,
    sampleRate: SAMPLE_RATE,
    now,
    onError,
    onText: (source, at, text, timing) => {
      onTiming?.(timing);
      labeller.add(source, at, text);
    },
  });
  const closers: (() => void)[] = [];
  let stopped = false;

  // Each source counts its own time from its samples, from when it opened,
  // so a phrase's time is when it was said, not when its chunk arrived.
  const open = async (source: AudioSource) => {
    const cutter = createPhraseCutter({
      sampleRate: SAMPLE_RATE,
      onPhrase: (phrase) => {
        if (source === 'mic' && skipMic(phrase.startedAt, phrase.endedAt)) return;
        transcriber.add(source, phrase);
      },
    });
    const startedAt = now();
    let samples = 0;
    const close = await openSource(source, (chunk) => {
      cutter.push(chunk, startedAt + (samples / SAMPLE_RATE) * 1000);
      samples += chunk.length;
    });
    // A source that finishes opening after stop (a permission prompt
    // answered late) is closed at once, so nothing is left listening.
    if (stopped) {
      close();
      return;
    }
    closers.push(() => {
      close();
      cutter.flush(startedAt + (samples / SAMPLE_RATE) * 1000);
    });
  };

  function stop() {
    stopped = true;
    transcriber.stop();
    labeller.stop();
    for (const close of closers.splice(0)) close();
  }

  return {
    /** Which sources are on. Without the mic nothing starts; without the call, the mic carries on alone. */
    async start(): Promise<{ mic: boolean; call: boolean }> {
      const [mic, call] = await Promise.allSettled([open('mic'), open('call')]);
      if (mic.status === 'rejected') {
        stop();
        throw mic.reason;
      }
      if (call.status === 'rejected') onError?.(call.reason);
      return { mic: true, call: call.status === 'fulfilled' };
    },
    stop,
  };
}
