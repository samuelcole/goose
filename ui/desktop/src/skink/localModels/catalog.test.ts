import { describe, expect, it } from 'vitest';
import {
  chooseSuggestion,
  OLLAMA_ALLOWLIST,
  plainModelName,
  suggestedModelName,
  type SuggestedModel,
} from './catalog';

const GiB = 1024 ** 3;

const CATALOG: SuggestedModel[] = [
  { spec: 'small/model', name: 'Small', downloadBytes: 4 * GiB, minMemoryBytes: 16 * GiB },
  { spec: 'medium/model', name: 'Medium', downloadBytes: 9 * GiB, minMemoryBytes: 32 * GiB },
  { spec: 'large/model', name: 'Large', downloadBytes: 20 * GiB, minMemoryBytes: 64 * GiB },
];

describe('chooseSuggestion', () => {
  it('picks the largest tier that fits this much memory', () => {
    const result = chooseSuggestion(
      { totalMemoryBytes: 32 * GiB, freeDiskBytes: 100 * GiB },
      CATALOG
    );
    expect(result).toEqual({ kind: 'suggest', model: CATALOG[1] });
  });

  it('picks the largest tier when memory exceeds every tier', () => {
    const result = chooseSuggestion(
      { totalMemoryBytes: 128 * GiB, freeDiskBytes: 100 * GiB },
      CATALOG
    );
    expect(result).toEqual({ kind: 'suggest', model: CATALOG[2] });
  });

  it('says too-small below the smallest tier', () => {
    const result = chooseSuggestion(
      { totalMemoryBytes: 8 * GiB, freeDiskBytes: 100 * GiB },
      CATALOG
    );
    expect(result).toEqual({ kind: 'too-small' });
  });

  it('is exactly at the boundary: memory equal to a tier fits that tier', () => {
    const result = chooseSuggestion(
      { totalMemoryBytes: 16 * GiB, freeDiskBytes: 100 * GiB },
      CATALOG
    );
    expect(result).toEqual({ kind: 'suggest', model: CATALOG[0] });
  });

  it('is low-disk when free disk is less than the download plus 10 GiB headroom', () => {
    const result = chooseSuggestion(
      { totalMemoryBytes: 16 * GiB, freeDiskBytes: 13 * GiB },
      CATALOG
    );
    expect(result).toEqual({ kind: 'low-disk', model: CATALOG[0], neededBytes: 14 * GiB });
  });

  it('falls back to a smaller tier that fits on disk when the largest does not', () => {
    const result = chooseSuggestion(
      { totalMemoryBytes: 64 * GiB, freeDiskBytes: 20 * GiB },
      CATALOG
    );
    expect(result).toEqual({ kind: 'suggest', model: CATALOG[1] });
  });

  it('is low-disk for the smallest fitting tier when no tier fits on disk', () => {
    const result = chooseSuggestion(
      { totalMemoryBytes: 64 * GiB, freeDiskBytes: 5 * GiB },
      CATALOG
    );
    expect(result).toEqual({ kind: 'low-disk', model: CATALOG[0], neededBytes: 14 * GiB });
  });

  it('is exactly at the low-disk boundary: free disk equal to the needed bytes fits', () => {
    const result = chooseSuggestion(
      { totalMemoryBytes: 16 * GiB, freeDiskBytes: 14 * GiB },
      CATALOG
    );
    expect(result).toEqual({ kind: 'suggest', model: CATALOG[0] });
  });

  it('is low-disk one byte under the boundary', () => {
    const result = chooseSuggestion(
      { totalMemoryBytes: 16 * GiB, freeDiskBytes: 14 * GiB - 1 },
      CATALOG
    );
    expect(result).toEqual({ kind: 'low-disk', model: CATALOG[0], neededBytes: 14 * GiB });
  });

  it('defaults to the real catalog when none is given', () => {
    const result = chooseSuggestion({ totalMemoryBytes: 1024, freeDiskBytes: 0 });
    expect(result.kind).toBe('too-small');
  });
});

// What the maintainer decided from the model eval (distro/model-eval).
describe('the real catalog', () => {
  const NEMOTRON = 'unsloth/NVIDIA-Nemotron-3.5-Bolt-E4B-GGUF:Q4_K_XL';
  const QWEN = 'unsloth/Qwen3.6-35B-A3B-GGUF:Q4_K_M';
  const plenty = 1024 * GiB;

  it('suggests Nemotron on a 16 GB computer, even one that reports a little under 16 GiB', () => {
    const result = chooseSuggestion({ totalMemoryBytes: 15.8 * GiB, freeDiskBytes: plenty });
    expect(result).toMatchObject({
      kind: 'suggest',
      model: { spec: NEMOTRON, name: 'Nemotron 3.5', downloadBytes: 5_060_482_240 },
    });
  });

  it('suggests Nemotron on a 32 GB computer too', () => {
    const result = chooseSuggestion({ totalMemoryBytes: 32 * GiB, freeDiskBytes: plenty });
    expect(result).toMatchObject({ kind: 'suggest', model: { spec: NEMOTRON } });
  });

  it('suggests Qwen 3.6 35B on a 48 GB computer, even one that reports a little under 48 GiB', () => {
    const result = chooseSuggestion({ totalMemoryBytes: 47.5 * GiB, freeDiskBytes: plenty });
    expect(result).toMatchObject({
      kind: 'suggest',
      model: { spec: QWEN, name: 'Qwen 3.6', downloadBytes: 22_134_528_992 },
    });
  });

  it('falls back to Nemotron on a 48 GB computer whose disk can take Nemotron but not Qwen', () => {
    const result = chooseSuggestion({ totalMemoryBytes: 64 * GiB, freeDiskBytes: 20 * GiB });
    expect(result).toMatchObject({ kind: 'suggest', model: { spec: NEMOTRON } });
  });

  it('points a computer with less than 16 GB to Otari', () => {
    expect(chooseSuggestion({ totalMemoryBytes: 12 * GiB, freeDiskBytes: plenty }).kind).toBe(
      'too-small'
    );
  });

  it('offers Qwen 3.6 or Gemma 4 E4B when Ollama already has them, Qwen first', () => {
    expect(OLLAMA_ALLOWLIST).toEqual({ 'qwen3.6:35b': 'Qwen 3.6', 'gemma4:e4b': 'Gemma 4' });
    expect(Object.keys(OLLAMA_ALLOWLIST)[0]).toBe('qwen3.6:35b');
  });

  it('still names Gemma 4 E4B for someone who downloaded it when it was the suggestion', () => {
    expect(suggestedModelName('local', 'unsloth/gemma-4-E4B-it-GGUF:Q4_K_M')).toBe('Gemma 4');
    expect(plainModelName('unsloth/gemma-4-E4B-it-GGUF:Q4_K_M')).toBe('Gemma 4');
    expect(suggestedModelName('local', NEMOTRON)).toBe('Nemotron 3.5');
    expect(suggestedModelName('local', QWEN)).toBe('Qwen 3.6');
  });
});
