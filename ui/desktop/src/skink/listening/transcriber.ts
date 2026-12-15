// Sends each phrase to goose's local Whisper, one at a time: goose holds one
// loaded model behind a lock, so sending them together only queues them in
// goose instead. No audio is kept: a phrase lives only until it is words.

import type { Phrase } from './phrases';
import type { AudioSource } from './speakers';

export function wavBase64(samples: Float32Array, sampleRate: number): string {
  const bytes = new Uint8Array(44 + samples.length * 2);
  const view = new DataView(bytes.buffer);
  const ascii = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) bytes[offset + i] = text.charCodeAt(i);
  };
  ascii(0, 'RIFF');
  view.setUint32(4, 36 + samples.length * 2, true);
  ascii(8, 'WAVE');
  ascii(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  ascii(36, 'data');
  view.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return globalThis.btoa(binary);
}

export interface TranscriptionTiming {
  /** From the end of the phrase to its words. */
  lagMs: number;
  /** Phrases still waiting behind this one. */
  queued: number;
}

export interface TranscriberOptions {
  /** goose's local transcription of a base64 WAV. */
  transcribe: (wavBase64: string) => Promise<string>;
  onText: (source: AudioSource, at: number, text: string, timing: TranscriptionTiming) => void;
  onError?: (error: unknown) => void;
  sampleRate?: number;
  now?: () => number;
}

export function createTranscriber({
  transcribe,
  onText,
  onError = () => {},
  sampleRate = 16_000,
  now = Date.now,
}: TranscriberOptions) {
  const queue: { source: AudioSource; phrase: Phrase }[] = [];
  let running = false;
  let stopped = false;

  const drain = async () => {
    if (running) return;
    running = true;
    while (queue.length > 0 && !stopped) {
      const { source, phrase } = queue.shift()!;
      try {
        const text = await transcribe(wavBase64(phrase.samples, sampleRate));
        if (stopped) break;
        onText(source, phrase.startedAt, text, {
          lagMs: now() - phrase.endedAt,
          queued: queue.length,
        });
      } catch (error) {
        if (!stopped) onError(error);
      }
    }
    running = false;
  };

  return {
    add(source: AudioSource, phrase: Phrase) {
      if (stopped) return;
      queue.push({ source, phrase });
      void drain();
    },
    stop() {
      stopped = true;
      queue.length = 0;
    },
  };
}
