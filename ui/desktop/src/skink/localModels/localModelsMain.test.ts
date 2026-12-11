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

  // Answers like a port at 127.0.0.1:11434: `routes` maps a path to its JSON body.
  function answering(routes: Record<string, unknown>) {
    const fetchMock = vi.fn(async (url: string) => {
      const path = new URL(url).pathname;
      if (!(path in routes)) return { ok: false, json: async () => ({}) };
      return { ok: true, json: async () => routes[path] };
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    return fetchMock;
  }

  it('lists installed model names when Ollama answers', async () => {
    answering({
      '/api/version': { version: '0.40.15' },
      '/api/tags': { models: [{ name: 'gemma3:4b' }, { name: 'qwen3:8b' }] },
    });
    expect(await listInstalledOllamaModels()).toEqual(['gemma3:4b', 'qwen3:8b']);
  });

  it("trusts no model list from something on Ollama's port that isn't Ollama", async () => {
    answering({ '/api/tags': { models: [{ name: 'gemma4:e4b' }] } });
    expect(await listInstalledOllamaModels()).toEqual([]);

    answering({
      '/api/version': { name: 'some other server' },
      '/api/tags': { models: [{ name: 'gemma4:e4b' }] },
    });
    expect(await listInstalledOllamaModels()).toEqual([]);
  });

  it('never throws when Ollama is not running', async () => {
    globalThis.fetch = vi
      .fn()
      .mockRejectedValue(new Error('ECONNREFUSED')) as unknown as typeof fetch;
    expect(await listInstalledOllamaModels()).toEqual([]);
  });

  it('returns nothing when the model list fails', async () => {
    answering({ '/api/version': { version: '0.40.15' } });
    expect(await listInstalledOllamaModels()).toEqual([]);
  });

  it('only reaches the local Ollama port', async () => {
    const fetchMock = answering({
      '/api/version': { version: '0.40.15' },
      '/api/tags': { models: [] },
    });
    await listInstalledOllamaModels();
    const urls = fetchMock.mock.calls.map((call) => call[0]);
    expect(urls).toEqual(['http://127.0.0.1:11434/api/version', 'http://127.0.0.1:11434/api/tags']);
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
