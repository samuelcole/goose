// Which local model onboarding suggests, and whether this computer can run
// one at all. The list itself is not decided yet: these are placeholders
// until the SKK-134 eval picks real models, and tests must inject their own
// catalog rather than depend on these values.
const GiB = 1024 ** 3;

export interface SuggestedModel {
  // What downloadHfModel takes, e.g. 'unsloth/gemma-4-E4B-it-GGUF:Q4_K_M'.
  spec: string;
  // Plain, user-facing, e.g. 'Gemma 4 (small)'. No model IDs or quantization.
  name: string;
  downloadBytes: number;
  minMemoryBytes: number;
}

export const SUGGESTED_LOCAL_MODELS: SuggestedModel[] = [
  {
    spec: 'unsloth/gemma-4-E4B-it-GGUF:Q4_K_M',
    name: 'Gemma 4 (small)',
    downloadBytes: 4.6 * GiB,
    minMemoryBytes: 16 * GiB,
  },
  {
    spec: 'unsloth/gemma-4-E27B-it-GGUF:Q4_K_M',
    name: 'Gemma 4 (large)',
    downloadBytes: 15 * GiB,
    minMemoryBytes: 32 * GiB,
  },
];

// Ollama model names Skink trusts to offer as-is, without a download.
export const OLLAMA_ALLOWLIST: string[] = ['gemma3:4b', 'gemma3:12b', 'qwen3:8b'];

// Headroom kept free beyond the download itself, for extraction and the
// model's own working files.
const DOWNLOAD_HEADROOM_BYTES = 10 * GiB;

export function plainModelName(
  modelId: string,
  catalog: SuggestedModel[] = SUGGESTED_LOCAL_MODELS
): string {
  return catalog.find((model) => model.spec === modelId)?.name ?? modelId;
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
  const model = fitting[0];
  if (!model) return { kind: 'too-small' };

  const neededBytes = model.downloadBytes + DOWNLOAD_HEADROOM_BYTES;
  if (machine.freeDiskBytes < neededBytes) return { kind: 'low-disk', model, neededBytes };
  return { kind: 'suggest', model };
}
