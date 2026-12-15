// Which local model onboarding suggests, and whether this computer can run
// one at all. The choices come from distro/model-eval: see its README for the
// results and the rule for replacing a model.
const GiB = 1024 ** 3;

export interface SuggestedModel {
  // What downloadHfModel takes, e.g. 'unsloth/gemma-4-E4B-it-GGUF:Q4_K_M'.
  spec: string;
  // Plain, user-facing, e.g. 'Gemma 4'. No model IDs or quantization.
  name: string;
  downloadBytes: number;
  minMemoryBytes: number;
}

// One per memory tier; onboarding suggests the largest this computer can run
// and has the disk for.
export const SUGGESTED_LOCAL_MODELS: SuggestedModel[] = [
  {
    spec: 'unsloth/NVIDIA-Nemotron-3.5-Bolt-E4B-GGUF:Q4_K_XL',
    name: 'Nemotron 3.5',
    downloadBytes: 5_060_482_240,
    // Meant for "16 GB" computers, which can report a little less than 16 GiB
    // once the system reserves its share.
    minMemoryBytes: 15 * GiB,
  },
  {
    spec: 'unsloth/Qwen3.6-35B-A3B-GGUF:Q4_K_M',
    name: 'Qwen 3.6',
    downloadBytes: 22_134_528_992,
    // Meant for "48 GB" computers, with the same allowance.
    minMemoryBytes: 47 * GiB,
  },
];

// Models onboarding suggested before, kept so a copy someone already
// downloaded is still found and keeps its plain name.
const EARLIER_SUGGESTIONS: SuggestedModel[] = [
  {
    spec: 'unsloth/gemma-4-E4B-it-GGUF:Q4_K_M',
    name: 'Gemma 4',
    downloadBytes: 4_977_171_584,
    minMemoryBytes: 15 * GiB,
  },
];

export const KNOWN_LOCAL_MODELS: SuggestedModel[] = [
  ...SUGGESTED_LOCAL_MODELS,
  ...EARLIER_SUGGESTIONS,
];

// Where onboarding looks for Ollama, and the address it gives goose for it.
export const OLLAMA_URL = 'http://127.0.0.1:11434';

// Models Skink offers as-is when Ollama already has them, by Ollama name,
// with the plain name the user sees. Best first: onboarding offers the first
// one Ollama has.
export const OLLAMA_ALLOWLIST: Record<string, string> = {
  'qwen3.6:35b': 'Qwen 3.6',
  'gemma4:e4b': 'Gemma 4',
};

// Headroom kept free beyond the download itself, for extraction and the
// model's own working files.
const DOWNLOAD_HEADROOM_BYTES = 10 * GiB;

export const formatGB = (bytes: number): string => `${(bytes / GiB).toFixed(1)} GB`;

export function plainModelName(
  modelId: string,
  catalog: SuggestedModel[] = KNOWN_LOCAL_MODELS
): string {
  return catalog.find((model) => model.spec === modelId)?.name ?? modelId;
}

/** The plain name of a model Skink suggests, downloaded or from Ollama; null for any other. */
export function suggestedModelName(providerId: string, modelId: string | null): string | null {
  if (!modelId) return null;
  if (providerId === 'local') {
    return KNOWN_LOCAL_MODELS.find((model) => model.spec === modelId)?.name ?? null;
  }
  if (providerId === 'ollama') return OLLAMA_ALLOWLIST[modelId] ?? null;
  return null;
}

export type SuggestionResult =
  | { kind: 'suggest'; model: SuggestedModel }
  | { kind: 'too-small' }
  | { kind: 'low-disk'; model: SuggestedModel; neededBytes: number };

export function chooseSuggestion(
  machine: { totalMemoryBytes: number; freeDiskBytes: number },
  catalog: SuggestedModel[] = SUGGESTED_LOCAL_MODELS
): SuggestionResult {
  const fitting = catalog
    .filter((model) => model.minMemoryBytes <= machine.totalMemoryBytes)
    .sort((a, b) => b.minMemoryBytes - a.minMemoryBytes);
  if (fitting.length === 0) return { kind: 'too-small' };

  const needed = (model: SuggestedModel) => model.downloadBytes + DOWNLOAD_HEADROOM_BYTES;
  const onDisk = fitting.find((model) => machine.freeDiskBytes >= needed(model));
  if (onDisk) return { kind: 'suggest', model: onDisk };
  const smallest = fitting[fitting.length - 1];
  return { kind: 'low-disk', model: smallest, neededBytes: needed(smallest) };
}
