import { afterEach, describe, expect, it, vi } from 'vitest';
import { SUGGESTED_LOCAL_MODELS } from '../localModels/catalog';
import { createLocalCompleter } from './localComplete';

const GEMMA = SUGGESTED_LOCAL_MODELS[0].spec;
const model = (id: string, state = 'Downloaded') => ({ id, status: { state } });

function setup(
  models = [model(GEMMA)],
  reply: () => Promise<{ text: string }> = async () => ({ text: '{"summary":"ok"}' })
) {
  const complete = vi.fn(reply);
  const listModels = vi.fn(async () => models);
  return { complete, listModels, completeLocally: createLocalCompleter({ complete, listModels }) };
}

afterEach(() => vi.useRealTimers());

describe('createLocalCompleter', () => {
  it("asks goose's local engine for the downloaded model Skink suggests, never the configured provider", async () => {
    const { complete, completeLocally } = setup();
    await expect(completeLocally('summarize', 'Summarize this')).resolves.toBe('{"summary":"ok"}');
    expect(complete).toHaveBeenCalledWith({
      messages: [{ role: 'user', text: 'Summarize this' }],
      localModel: GEMMA,
    });
  });

  it('stays silent, and asks nothing, when no suggested model is downloaded', async () => {
    const { complete, completeLocally } = setup([
      model(GEMMA, 'Downloading'),
      model('someone/else-GGUF:Q8_0'),
    ]);
    await expect(completeLocally('judge', 'x')).resolves.toBe('');
    expect(complete).not.toHaveBeenCalled();
  });

  it('stays silent when the model fails', async () => {
    const { completeLocally } = setup(undefined, async () => {
      throw new Error('Local model isn’t available');
    });
    await expect(completeLocally('judge', 'x')).resolves.toBe('');
  });

  it('gives up on a reply that takes too long, longer for a summary', async () => {
    vi.useFakeTimers();
    const { completeLocally } = setup(undefined, () => new Promise(() => {}));
    let judged: string | undefined;
    void completeLocally('judge', 'x').then((t) => (judged = t));
    let summarized: string | undefined;
    void completeLocally('summarize', 'x').then((t) => (summarized = t));
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    expect(judged).toBe('');
    expect(summarized).toBeUndefined();
    await vi.advanceTimersByTimeAsync(3 * 60_000);
    expect(summarized).toBe('');
  });

  it('looks the model up again once one is downloaded', async () => {
    const models = [model(GEMMA, 'Downloading')];
    const { complete, completeLocally } = setup(models);
    await completeLocally('judge', 'x');
    models[0] = model(GEMMA);
    await completeLocally('judge', 'x');
    expect(complete).toHaveBeenCalledTimes(1);
  });
});
