import { describe, expect, it, vi } from 'vitest';
import { createTranscriber, wavBase64 } from './transcriber';

const phrase = (startedAt: number, seconds = 1) => ({
  startedAt,
  endedAt: startedAt + seconds * 1000,
  samples: new Float32Array(16_000 * seconds).fill(0.1),
});

describe('wavBase64', () => {
  it('encodes 16 kHz mono 16-bit PCM with a WAV header', () => {
    const bytes = Uint8Array.from(
      globalThis.atob(wavBase64(new Float32Array([0, 1, -1]), 16_000)),
      (c) => c.charCodeAt(0)
    );
    const view = new DataView(bytes.buffer);
    expect(String.fromCharCode(...bytes.slice(0, 4))).toBe('RIFF');
    expect(view.getUint32(24, true)).toBe(16_000);
    expect(view.getUint16(22, true)).toBe(1);
    expect(bytes.length).toBe(44 + 3 * 2);
    expect(view.getInt16(46, true)).toBe(32767);
    expect(view.getInt16(48, true)).toBe(-32768);
  });
});

describe('createTranscriber', () => {
  it('transcribes one phrase at a time, in order, with its source and start time', async () => {
    const order: string[] = [];
    let release!: () => void;
    const first = new Promise<void>((r) => (release = r));
    const transcribe = vi.fn(async (audio: string) => {
      order.push(`start ${order.length}`);
      if (order.length === 1) await first;
      return `words ${audio.length > 0}`;
    });
    const onText = vi.fn();
    const t = createTranscriber({ transcribe, onText });

    t.add('call', phrase(1_000));
    t.add('mic', phrase(2_000));
    await vi.waitFor(() => expect(transcribe).toHaveBeenCalledTimes(1));
    expect(onText).not.toHaveBeenCalled();
    release();
    await vi.waitFor(() => expect(onText).toHaveBeenCalledTimes(2));
    expect(onText.mock.calls).toEqual([
      ['call', 1_000, 'words true', expect.any(Object)],
      ['mic', 2_000, 'words true', expect.any(Object)],
    ]);
  });

  it('reports how far behind the speech each line is', async () => {
    const now = vi.fn(() => 5_000);
    const onText = vi.fn();
    const t = createTranscriber({ transcribe: async () => 'hi there', onText, now });
    t.add('mic', phrase(1_000, 2));
    await vi.waitFor(() => expect(onText).toHaveBeenCalled());
    expect(onText.mock.calls[0][3]).toEqual({ lagMs: 2_000, queued: 0 });
  });

  it('carries on after a failed transcription', async () => {
    const transcribe = vi
      .fn()
      .mockRejectedValueOnce(new Error('model not loaded'))
      .mockResolvedValueOnce('second');
    const onText = vi.fn();
    const onError = vi.fn();
    const t = createTranscriber({ transcribe, onText, onError });
    t.add('mic', phrase(1_000));
    t.add('mic', phrase(3_000));
    await vi.waitFor(() => expect(onText).toHaveBeenCalledTimes(1));
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: 'model not loaded' }));
    expect(onText.mock.calls[0][2]).toBe('second');
  });

  it('drops queued phrases when stopped, and transcribes nothing after', async () => {
    let release!: () => void;
    const transcribe = vi.fn(() => new Promise<string>((r) => (release = () => r('late'))));
    const onText = vi.fn();
    const t = createTranscriber({ transcribe, onText });
    t.add('mic', phrase(1_000));
    t.add('mic', phrase(2_000));
    await vi.waitFor(() => expect(transcribe).toHaveBeenCalledTimes(1));
    t.stop();
    release();
    t.add('mic', phrase(3_000));
    await new Promise((r) => setTimeout(r, 10));
    expect(transcribe).toHaveBeenCalledTimes(1);
    expect(onText).not.toHaveBeenCalled();
  });
});
