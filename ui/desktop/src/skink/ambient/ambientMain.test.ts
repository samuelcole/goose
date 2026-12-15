import { describe, expect, it, vi } from 'vitest';
import {
  AMBIENT_IPC,
  AMBIENT_MODELS,
  completeLocally,
  registerAmbientIpc,
  type FetchInit,
} from './ambientMain';

function ollamaReply(content: string, ok = true) {
  return { ok, json: async () => ({ message: { role: 'assistant', content } }) } as Response;
}

describe('completeLocally', () => {
  it('asks the local model for JSON, at temperature 0, and returns its reply', async () => {
    const fetchImpl = vi.fn(async () => ollamaReply('{"action":"none"}'));
    expect(await completeLocally('judge', 'the prompt', fetchImpl)).toBe('{"action":"none"}');

    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, FetchInit];
    expect(url).toBe('http://127.0.0.1:11434/api/chat');
    expect(JSON.parse(String(init?.body))).toEqual({
      model: AMBIENT_MODELS.judge,
      messages: [{ role: 'user', content: 'the prompt' }],
      format: 'json',
      stream: false,
      options: { temperature: 0 },
    });
  });

  it('uses the larger model for reflections', async () => {
    const fetchImpl = vi.fn(async () => ollamaReply('{}'));
    await completeLocally('reflect', 'p', fetchImpl);
    const [, init] = fetchImpl.mock.calls[0] as unknown as [string, FetchInit];
    expect(JSON.parse(String(init?.body)).model).toBe(AMBIENT_MODELS.reflect);
  });

  it('summarizes with the small model, without thinking, with a cap on its length and more time for a long meeting', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    try {
      const fetchImpl = vi.fn(async () => ollamaReply('{}'));
      await completeLocally('summarize', 'p', fetchImpl);
      const [, init] = fetchImpl.mock.calls[0] as unknown as [string, FetchInit];
      expect(JSON.parse(String(init?.body))).toEqual({
        model: AMBIENT_MODELS.judge,
        messages: [{ role: 'user', content: 'p' }],
        format: 'json',
        stream: false,
        think: false,
        options: { temperature: 0, num_predict: 600 },
      });
      expect(timeout).toHaveBeenLastCalledWith(5 * 60_000);

      await completeLocally('judge', 'p', fetchImpl);
      expect(timeout).toHaveBeenLastCalledWith(120_000);
    } finally {
      timeout.mockRestore();
    }
  });

  it('gives an empty reply, which means silence, when the model is unreachable or fails', async () => {
    expect(
      await completeLocally('judge', 'p', async () => {
        throw new Error('connection refused');
      })
    ).toBe('');
    expect(await completeLocally('judge', 'p', async () => ollamaReply('x', false))).toBe('');
  });
});

describe('registerAmbientIpc', () => {
  it('answers only the known kinds, with a string prompt', async () => {
    const handlers = new Map<string, (...args: unknown[]) => unknown>();
    const fetchImpl = vi.fn(async () => ollamaReply('{"action":"none"}'));
    registerAmbientIpc({ handle: (channel, handler) => handlers.set(channel, handler) }, fetchImpl);
    const complete = handlers.get(AMBIENT_IPC.complete)!;

    expect(await complete({}, 'judge', 'p')).toBe('{"action":"none"}');
    expect(await complete({}, 'summarize', 'p')).toBe('{"action":"none"}');
    expect(await complete({}, 'anything-else', 'p')).toBe('');
    expect(await complete({}, 'judge', 42)).toBe('');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
});
