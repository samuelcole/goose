import { describe, expect, it } from 'vitest';
import { chooseSuggestion, OLLAMA_ALLOWLIST, type SuggestedModel } from './catalog';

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
  it('suggests Gemma 4 E4B on a 16 GB computer, even one that reports a little under 16 GiB', () => {
    const result = chooseSuggestion({ totalMemoryBytes: 15.8 * GiB, freeDiskBytes: 100 * GiB });
    expect(result).toMatchObject({
      kind: 'suggest',
      model: { spec: 'unsloth/gemma-4-E4B-it-GGUF:Q4_K_M', downloadBytes: 4_977_171_584 },
    });
  });

  it('points a computer with less than 16 GB to Otari', () => {
    expect(chooseSuggestion({ totalMemoryBytes: 12 * GiB, freeDiskBytes: 100 * GiB }).kind).toBe(
      'too-small'
    );
  });

  it('suggests one model for every computer that can run it', () => {
    const big = chooseSuggestion({ totalMemoryBytes: 128 * GiB, freeDiskBytes: 1024 * GiB });
    const small = chooseSuggestion({ totalMemoryBytes: 16 * GiB, freeDiskBytes: 1024 * GiB });
    expect(big).toEqual(small);
  });

  it('offers Gemma 4 E4B when Ollama already has it', () => {
    expect(Object.keys(OLLAMA_ALLOWLIST)).toEqual(['gemma4:e4b']);
  });
});
