import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createListener, type OpenSource } from './listener';
import type { AudioSource } from './speakers';
import type { SpokenLine } from '../ambient/types';

const RATE = 16_000;
const tone = (ms: number, level = 0.2) => new Float32Array((RATE * ms) / 1000).fill(level);
const quiet = (ms: number) => new Float32Array((RATE * ms) / 1000);

let feeds: Partial<Record<AudioSource, (samples: Float32Array) => void>>;
let closed: AudioSource[];
let lines: SpokenLine[];
let transcribe: ReturnType<typeof vi.fn<(wav: string) => Promise<string>>>;

const opener =
  (fail: AudioSource[] = []): OpenSource =>
  async (source, onChunk) => {
    if (fail.includes(source)) throw new Error(`${source} refused`);
    feeds[source] = onChunk;
    return () => closed.push(source);
  };

function speak(source: AudioSource) {
  feeds[source]!(tone(1_000));
  feeds[source]!(quiet(1_000));
}

beforeEach(() => {
  vi.useFakeTimers();
  feeds = {};
  closed = [];
  lines = [];
  transcribe = vi.fn(async (_wav: string) => 'We should ship on Thursday.');
});
afterEach(() => vi.useRealTimers());

describe('createListener', () => {
  it('turns a phrase from the call into a line from the others, transcribed on this computer', async () => {
    const listener = createListener({
      openSource: opener(),
      transcribe,
      onLine: (l) => lines.push(l),
    });
    await expect(listener.start()).resolves.toEqual({ mic: true, call: true });
    speak('call');
    await vi.advanceTimersByTimeAsync(0);
    expect(transcribe).toHaveBeenCalledTimes(1);
    expect(lines).toEqual([
      expect.objectContaining({
        speaker: 'Others on the call',
        isUser: false,
        text: 'We should ship on Thursday.',
      }),
    ]);
  });

  it("labels the user's own words once the call has been heard, and drops the call's echo in the mic", async () => {
    const listener = createListener({
      openSource: opener(),
      transcribe,
      onLine: (l) => lines.push(l),
    });
    await listener.start();
    speak('call');
    await vi.advanceTimersByTimeAsync(0);
    speak('mic');
    transcribe.mockResolvedValueOnce('Sure, I can do that.');
    speak('mic');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(lines.map((l) => [l.speaker, l.text])).toEqual([
      ['Others on the call', 'We should ship on Thursday.'],
      ['You', 'Sure, I can do that.'],
    ]);
  });

  it('keeps listening to the mic when call audio is refused', async () => {
    const listener = createListener({
      openSource: opener(['call']),
      transcribe,
      onLine: (l) => lines.push(l),
    });
    await expect(listener.start()).resolves.toEqual({ mic: true, call: false });
    speak('mic');
    await vi.advanceTimersByTimeAsync(0);
    expect(lines).toEqual([
      expect.objectContaining({ speaker: 'Someone in the room', isUser: false }),
    ]);
  });

  it('fails to start, and holds nothing open, when the mic is refused', async () => {
    const listener = createListener({
      openSource: opener(['mic']),
      transcribe,
      onLine: (l) => lines.push(l),
    });
    await expect(listener.start()).rejects.toThrow('mic refused');
    expect(closed).toEqual(['call']);
  });

  it('closes both sources and drops what is still waiting when stopped', async () => {
    let finish: (text: string) => void = () => {};
    transcribe.mockImplementation(() => new Promise<string>((resolve) => (finish = resolve)));
    const listener = createListener({
      openSource: opener(),
      transcribe,
      onLine: (l) => lines.push(l),
    });
    await listener.start();
    speak('call');
    feeds.mic!(tone(1_000));
    listener.stop();
    finish('Too late.');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(closed.sort()).toEqual(['call', 'mic']);
    expect(lines).toEqual([]);
  });

  it('closes a source that finishes opening after listening was stopped', async () => {
    let opened: () => void = () => {};
    const slow: OpenSource = async (source, onChunk) => {
      if (source === 'mic') await new Promise<void>((resolve) => (opened = resolve));
      feeds[source] = onChunk;
      return () => closed.push(source);
    };
    const listener = createListener({ openSource: slow, transcribe, onLine: (l) => lines.push(l) });
    const starting = listener.start().catch(() => undefined);
    await vi.advanceTimersByTimeAsync(0);
    listener.stop();
    opened();
    await starting;
    expect(closed.sort()).toEqual(['call', 'mic']);
  });

  it('reports how far behind transcription runs', async () => {
    const onTiming = vi.fn();
    const listener = createListener({
      openSource: opener(),
      transcribe,
      onLine: () => {},
      onTiming,
    });
    await listener.start();
    speak('call');
    await vi.advanceTimersByTimeAsync(0);
    expect(onTiming).toHaveBeenCalledWith(
      expect.objectContaining({ lagMs: expect.any(Number), queued: 0 })
    );
  });

  it("drops what the mic hears while Skink's own dictation is recording, but not the call", async () => {
    const listener = createListener({
      openSource: opener(),
      transcribe,
      onLine: (l) => lines.push(l),
      skipMic: () => true,
    });
    await listener.start();
    speak('mic');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(transcribe).not.toHaveBeenCalled();
    speak('call');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(transcribe).toHaveBeenCalledTimes(1);
    expect(lines.map((l) => l.speaker)).toEqual(['Others on the call']);
  });
});
