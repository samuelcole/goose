// Cuts a stream of audio into spoken phrases at the pauses, so each phrase
// can be transcribed on its own as soon as it ends. Whisper isn't a streaming
// model: a phrase is the smallest piece it can turn into words, and a shorter
// phrase means its words arrive sooner.

export interface Phrase {
  startedAt: number;
  endedAt: number;
  samples: Float32Array;
}

export interface PhraseCutterOptions {
  sampleRate: number;
  onPhrase: (phrase: Phrase) => void;
  /** Loudness (RMS of samples in [-1, 1]) above which a chunk counts as speech. */
  threshold?: number;
  /** A pause this long ends a phrase. */
  silenceMs?: number;
  /** A phrase is cut here even mid-speech, so its words don't wait too long. */
  maxMs?: number;
  /** Less speech than this is a click or a cough, not words. */
  minSpeechMs?: number;
  /** Audio kept from before speech starts, so the first word isn't clipped. */
  preRollMs?: number;
}

// The dictation recorder's threshold, found by trial on 16 kHz input.
const DEFAULT_THRESHOLD = 0.015;

function rms(samples: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
  return samples.length === 0 ? 0 : Math.sqrt(sum / samples.length);
}

function join(chunks: Float32Array[]): Float32Array {
  const out = new Float32Array(chunks.reduce((n, c) => n + c.length, 0));
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

export function createPhraseCutter({
  sampleRate,
  onPhrase,
  threshold = DEFAULT_THRESHOLD,
  silenceMs = 700,
  maxMs = 10_000,
  minSpeechMs = 250,
  preRollMs = 200,
}: PhraseCutterOptions) {
  const msOf = (samples: number) => (samples * 1000) / sampleRate;

  let preRoll: { chunk: Float32Array; at: number }[] = [];
  let chunks: Float32Array[] = [];
  let startedAt = 0;
  let speechMs = 0;
  let lastSpeechEnd = 0;
  let inPhrase = false;

  const reset = () => {
    chunks = [];
    speechMs = 0;
    inPhrase = false;
  };

  const finish = () => {
    if (speechMs >= minSpeechMs) {
      onPhrase({ startedAt, endedAt: lastSpeechEnd, samples: join(chunks) });
    }
    reset();
  };

  return {
    /** One chunk of mono audio that began at `at` (ms). */
    push(chunk: Float32Array, at: number) {
      const duration = msOf(chunk.length);
      const loud = rms(chunk) > threshold;

      if (!inPhrase) {
        if (!loud) {
          preRoll.push({ chunk, at });
          let kept = preRoll.reduce((n, p) => n + msOf(p.chunk.length), 0);
          while (preRoll.length > 0 && kept > preRollMs) {
            kept -= msOf(preRoll[0].chunk.length);
            preRoll.shift();
          }
          return;
        }
        inPhrase = true;
        startedAt = at;
        chunks = preRoll.map((p) => p.chunk);
        preRoll = [];
      }

      chunks.push(chunk);
      if (loud) {
        speechMs += duration;
        lastSpeechEnd = at + duration;
      }

      if (lastSpeechEnd - startedAt >= maxMs) {
        finish();
      } else if (!loud && at + duration - lastSpeechEnd >= silenceMs) {
        finish();
      }
    },

    /** Hands over any speech still in progress, e.g. when listening stops. */
    flush(_at: number) {
      if (inPhrase) finish();
      preRoll = [];
    },
  };
}
