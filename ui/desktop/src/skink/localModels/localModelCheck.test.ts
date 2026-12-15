import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SUGGESTED_LOCAL_MODELS, type SuggestedModel } from './catalog';
import type { LocalModelResponse } from '../../acp/local-inference';

const localInference = vi.hoisted(() => ({ listLocalModels: vi.fn() }));
vi.mock('../../acp/local-inference', () => localInference);

import {
  checkLocalModels,
  localCardSize,
  runsLocally,
  type LocalModelCheck,
} from './localModelCheck';

const GiB = 1024 ** 3;
const MODEL: SuggestedModel = SUGGESTED_LOCAL_MODELS[0];
const NEMOTRON = 'unsloth/NVIDIA-Nemotron-3.5-Bolt-E4B-GGUF:Q4_K_XL';
const FITS = { totalMemoryBytes: 1024 * GiB, freeDiskBytes: 1024 * GiB };

function model(id: string, state: 'Downloaded' | 'Downloading' | 'NotDownloaded') {
  return { id, status: { state } } as unknown as LocalModelResponse;
}

function check(overrides: Partial<LocalModelCheck>): LocalModelCheck {
  return {
    downloaded: null,
    activeDownloadId: null,
    ollamaModel: null,
    suggestion: { kind: 'too-small' },
    ...overrides,
  };
}

let electronLocalModels: {
  machineInfo: ReturnType<typeof vi.fn>;
  ollamaModels: ReturnType<typeof vi.fn>;
};

beforeEach(() => {
  vi.clearAllMocks();
  localInference.listLocalModels.mockResolvedValue([]);
  electronLocalModels = {
    machineInfo: vi.fn().mockResolvedValue(FITS),
    ollamaModels: vi.fn().mockResolvedValue([]),
  };
  (window.electron as unknown as { localModels: typeof electronLocalModels }).localModels =
    electronLocalModels;
});

describe('checkLocalModels', () => {
  it('reports a fitting suggestion and nothing on this computer yet', async () => {
    expect(await checkLocalModels()).toEqual({
      downloaded: null,
      activeDownloadId: null,
      ollamaModel: null,
      suggestion: { kind: 'suggest', model: expect.objectContaining({ spec: NEMOTRON }) },
    });
  });

  it('finds a downloaded or downloading suggested model, and ignores models Skink does not suggest', async () => {
    localInference.listLocalModels.mockResolvedValue([
      model('someone/other-GGUF:Q8_0', 'Downloaded'),
      model(MODEL.spec, 'Downloaded'),
    ]);
    expect((await checkLocalModels()).downloaded?.id).toBe(MODEL.spec);

    localInference.listLocalModels.mockResolvedValue([
      model('someone/other-GGUF:Q8_0', 'Downloading'),
      model(MODEL.spec, 'Downloading'),
    ]);
    expect((await checkLocalModels()).activeDownloadId).toBe(MODEL.spec);
  });

  it('finds only allowlisted Ollama models', async () => {
    electronLocalModels.ollamaModels.mockResolvedValue(['llama3:8b', 'gemma4:e4b']);
    expect((await checkLocalModels()).ollamaModel).toBe('gemma4:e4b');

    electronLocalModels.ollamaModels.mockResolvedValue(['llama3:8b']);
    expect((await checkLocalModels()).ollamaModel).toBeNull();
  });

  it("prefers the better allowlisted Ollama model, whatever Ollama's order", async () => {
    electronLocalModels.ollamaModels.mockResolvedValue(['gemma4:e4b', 'qwen3.6:35b']);
    expect((await checkLocalModels()).ollamaModel).toBe('qwen3.6:35b');
  });

  it('finds a Gemma 4 E4B downloaded when it was the suggestion', async () => {
    localInference.listLocalModels.mockResolvedValue([
      model('unsloth/gemma-4-E4B-it-GGUF:Q4_K_M', 'Downloaded'),
    ]);
    expect((await checkLocalModels()).downloaded?.id).toBe('unsloth/gemma-4-E4B-it-GGUF:Q4_K_M');
  });
});

describe('runsLocally', () => {
  it('is true when a suggested model fits, or one is already here or on its way', () => {
    expect(runsLocally(check({ suggestion: { kind: 'suggest', model: MODEL } }))).toBe(true);
    expect(runsLocally(check({ downloaded: model(MODEL.spec, 'Downloaded') }))).toBe(true);
    expect(runsLocally(check({ ollamaModel: 'gemma4:e4b' }))).toBe(true);
    expect(runsLocally(check({ activeDownloadId: MODEL.spec }))).toBe(true);
  });

  it('is false when no model fits and none is here', () => {
    expect(runsLocally(check({ suggestion: { kind: 'too-small' } }))).toBe(false);
    expect(
      runsLocally(check({ suggestion: { kind: 'low-disk', model: MODEL, neededBytes: 20 * GiB } }))
    ).toBe(false);
  });
});

describe('localCardSize', () => {
  it("is the suggested model's download size when it would be downloaded", () => {
    expect(localCardSize(check({ suggestion: { kind: 'suggest', model: MODEL } }))).toEqual({
      kind: 'download',
      bytes: MODEL.downloadBytes,
    });
    expect(
      localCardSize(check({ suggestion: { kind: 'low-disk', model: MODEL, neededBytes: 1 } }))
    ).toEqual({ kind: 'download', bytes: MODEL.downloadBytes });
  });

  it('says no download is needed when a model is already here or downloading', () => {
    const fits = { suggestion: { kind: 'suggest', model: MODEL } } as const;
    expect(localCardSize(check({ ...fits, downloaded: model(MODEL.spec, 'Downloaded') }))).toEqual({
      kind: 'here',
    });
    expect(localCardSize(check({ ...fits, ollamaModel: 'gemma4:e4b' }))).toEqual({ kind: 'here' });
    expect(localCardSize(check({ ...fits, activeDownloadId: MODEL.spec }))).toEqual({
      kind: 'here',
    });
  });

  it('says the computer is too small when no model fits it', () => {
    expect(localCardSize(check({ suggestion: { kind: 'too-small' } }))).toEqual({
      kind: 'too-small',
    });
  });
});
