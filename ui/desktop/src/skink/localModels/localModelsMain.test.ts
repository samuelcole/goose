import { afterEach, describe, expect, it, vi } from 'vitest';

const os = vi.hoisted(() => ({
  totalmem: vi.fn(() => 17_179_869_184),
  homedir: vi.fn(() => '/home/skink'),
}));
vi.mock('node:os', () => ({ default: os, ...os }));

const statfs = vi.hoisted(() => vi.fn());
vi.mock('node:fs', () => ({ default: { promises: { statfs } }, promises: { statfs } }));

import {
  getMachineInfo,
  listInstalledOllamaModels,
  registerLocalModelsIpc,
} from './localModelsMain';

describe('getMachineInfo', () => {
  it('reports total memory and free disk from this computer', async () => {
    statfs.mockResolvedValue({ bavail: 1000, bsize: 4096 });
    const info = await getMachineInfo();
    expect(info).toEqual({ totalMemoryBytes: 17_179_869_184, freeDiskBytes: 1000 * 4096 });
    expect(statfs).toHaveBeenCalledWith('/home/skink');
  });
});

describe('listInstalledOllamaModels', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('lists installed model names', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ models: [{ name: 'gemma3:4b' }, { name: 'qwen3:8b' }] }),
    }) as unknown as typeof fetch;
    expect(await listInstalledOllamaModels()).toEqual(['gemma3:4b', 'qwen3:8b']);
  });

  it('never throws when Ollama is not running', async () => {
    globalThis.fetch = vi
      .fn()
      .mockRejectedValue(new Error('ECONNREFUSED')) as unknown as typeof fetch;
    expect(await listInstalledOllamaModels()).toEqual([]);
  });

  it('returns nothing on a non-ok response', async () => {
    globalThis.fetch = vi
      .fn()
      .mockResolvedValue({ ok: false, json: async () => ({}) }) as unknown as typeof fetch;
    expect(await listInstalledOllamaModels()).toEqual([]);
  });

  it('only reaches the local Ollama port', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ models: [] }) });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    await listInstalledOllamaModels();
    expect(fetchMock).toHaveBeenCalledWith('http://127.0.0.1:11434/api/tags', expect.anything());
  });
});

describe('registerLocalModelsIpc', () => {
  it('registers a handler for machine info and installed Ollama models', () => {
    const handle = vi.fn();
    registerLocalModelsIpc({ handle } as never);
    const channels = handle.mock.calls.map((call) => call[0]);
    expect(channels).toEqual(
      expect.arrayContaining([
        'skink-local-models:machine-info',
        'skink-local-models:ollama-models',
      ])
    );
  });
});
