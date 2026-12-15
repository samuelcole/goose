import { afterEach, describe, expect, it, vi } from 'vitest';
import { SUGGESTED_LOCAL_MODELS } from '../localModels/catalog';
import { createLocalCompleter, type LocalCompleteDeps } from './localComplete';

const GEMMA = SUGGESTED_LOCAL_MODELS[0].spec;
const model = (id: string, state = 'Downloaded') => ({ id, status: { state } });

const NEMOTRON = 'nvidia/some-nemotron-GGUF:Q4_K_M';

function setup(
  models = [model(GEMMA)],
  reply: () => Promise<{ text: string }> = async () => ({ text: '{"summary":"ok"}' }),
  configured: () => Promise<{ providerId: string | null; modelId: string | null }> = async () => ({
    providerId: 'openai',
    modelId: 'gpt-5',
  })
) {
  const complete = vi.fn<LocalCompleteDeps['complete']>(reply);
  const listModels = vi.fn(async () => models);
  const configuredModel = vi.fn(configured);
  return {
    complete,
    listModels,
    completeLocally: createLocalCompleter({ complete, listModels, configuredModel }),
  };
}

const askedFor = (complete: ReturnType<typeof setup>['complete']) =>
  complete.mock.calls.map(([request]) => request.localModel);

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

  it('uses the chat model the user chose when it is a downloaded local model', async () => {
    const { complete, completeLocally } = setup(
      [model(GEMMA), model(NEMOTRON)],
      undefined,
      async () => ({
        providerId: 'local',
        modelId: NEMOTRON,
      })
    );
    await completeLocally('summarize', 'x');
    expect(askedFor(complete)).toEqual([NEMOTRON]);
  });

  it('ignores a chat model from another provider, even one named like a downloaded local model', async () => {
    const { complete, completeLocally } = setup(
      [model(GEMMA), model(NEMOTRON)],
      undefined,
      async () => ({
        providerId: 'openrouter',
        modelId: NEMOTRON,
      })
    );
    await completeLocally('summarize', 'x');
    expect(askedFor(complete)).toEqual([GEMMA]);
  });

  it("uses a suggested model when the chosen local model isn't downloaded", async () => {
    const { complete, completeLocally } = setup(
      [model(GEMMA), model(NEMOTRON, 'Downloading')],
      undefined,
      async () => ({ providerId: 'local', modelId: NEMOTRON })
    );
    await completeLocally('summarize', 'x');
    expect(askedFor(complete)).toEqual([GEMMA]);
  });

  it('uses a suggested model when reading the chosen model fails', async () => {
    const { complete, completeLocally } = setup(undefined, undefined, async () => {
      throw new Error('goose is restarting');
    });
    await completeLocally('summarize', 'x');
    expect(askedFor(complete)).toEqual([GEMMA]);
  });

  it('uses any downloaded local model when no suggested one is', async () => {
    const { complete, completeLocally } = setup([model(GEMMA, 'Downloading'), model(NEMOTRON)]);
    await completeLocally('summarize', 'x');
    expect(askedFor(complete)).toEqual([NEMOTRON]);
  });

  it('stays silent, and asks nothing, when no local model is downloaded', async () => {
    const { complete, completeLocally } = setup([
      model(GEMMA, 'Downloading'),
      model(NEMOTRON, 'NotDownloaded'),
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
