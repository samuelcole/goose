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

export const SUGGESTED_LOCAL_MODELS: SuggestedModel[] = [
  {
    spec: 'unsloth/gemma-4-E4B-it-GGUF:Q4_K_M',
    name: 'Gemma 4',
    downloadBytes: 4_977_171_584,
    // Meant for "16 GB" computers, which can report a little less than 16 GiB
    // once the system reserves its share.
    minMemoryBytes: 15 * GiB,
  },
];

// Where onboarding looks for Ollama, and the address it gives goose for it.
export const OLLAMA_URL = 'http://127.0.0.1:11434';

// Models Skink offers as-is when Ollama already has them, by Ollama name,
// with the plain name the user sees.
export const OLLAMA_ALLOWLIST: Record<string, string> = { 'gemma4:e4b': 'Gemma 4' };

// Headroom kept free beyond the download itself, for extraction and the
// model's own working files.
const DOWNLOAD_HEADROOM_BYTES = 10 * GiB;

export const formatGB = (bytes: number): string => `${(bytes / GiB).toFixed(1)} GB`;

export function plainModelName(
  modelId: string,
  catalog: SuggestedModel[] = SUGGESTED_LOCAL_MODELS
): string {
  return catalog.find((model) => model.spec === modelId)?.name ?? modelId;
}

/** The plain name of a model Skink suggests, downloaded or from Ollama; null for any other. */
export function suggestedModelName(providerId: string, modelId: string | null): string | null {
  if (!modelId) return null;
  if (providerId === 'local') {
    return SUGGESTED_LOCAL_MODELS.find((model) => model.spec === modelId)?.name ?? null;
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
  const model = fitting[0];
  if (!model) return { kind: 'too-small' };

  const neededBytes = model.downloadBytes + DOWNLOAD_HEADROOM_BYTES;
  if (machine.freeDiskBytes < neededBytes) return { kind: 'low-disk', model, neededBytes };
  return { kind: 'suggest', model };
}
