// The model Skink chooses for someone who connects to Otari, so a newcomer
// never faces a list of hundreds of model IDs. Open-weights models first,
// balancing quality against cost, since it's the default for everyone who
// doesn't choose. Firefox's Smart Window offers Mistral Small 4 as its
// personal-help model; the list starts one step above it.
export const PREFERRED_OTARI_MODELS = [
  'mistralai/mistral-large-4',
  'z-ai/glm-5.3',
  'deepseek/deepseek-v4.1-flash',
  'mistralai/mistral-small-4',
] as const;

/** The first preferred model on offer, otherwise the first one listed. */
export function pickOtariModel(models: readonly string[]): string | undefined {
  return PREFERRED_OTARI_MODELS.find((preferred) => models.includes(preferred)) ?? models[0];
}
