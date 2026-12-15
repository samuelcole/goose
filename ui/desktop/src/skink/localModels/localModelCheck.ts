// What this computer has and can run, checked once on the welcome screen:
// onboarding uses it to pick which card starts selected and what the
// "On this computer" card says, and hands it to SuggestedLocalModel.
import { listLocalModels, type LocalModelResponse } from '../../acp/local-inference';
import {
  chooseSuggestion,
  OLLAMA_ALLOWLIST,
  KNOWN_LOCAL_MODELS,
  type SuggestionResult,
} from './catalog';

export interface LocalModelCheck {
  downloaded: LocalModelResponse | null;
  activeDownloadId: string | null;
  ollamaModel: string | null;
  suggestion: SuggestionResult;
}

export async function checkLocalModels(): Promise<LocalModelCheck> {
  // The bridge calls go first: if one throws before Promise.all exists, no
  // goose request has started whose failure would go unhandled.
  const [ollamaModels, machine, models] = await Promise.all([
    window.electron.localModels.ollamaModels(),
    window.electron.localModels.machineInfo(),
    listLocalModels(),
  ]);

  // Only a model Skink suggests, or did, has a plain name; others stay in Settings.
  const suggested = models.filter((model) =>
    KNOWN_LOCAL_MODELS.some((entry) => entry.spec === model.id)
  );
  return {
    downloaded: suggested.find((model) => model.status.state === 'Downloaded') ?? null,
    activeDownloadId: suggested.find((model) => model.status.state === 'Downloading')?.id ?? null,
    ollamaModel: Object.keys(OLLAMA_ALLOWLIST).find((name) => ollamaModels.includes(name)) ?? null,
    suggestion: chooseSuggestion(machine),
  };
}

function modelIsHere(check: LocalModelCheck): boolean {
  return Boolean(check.downloaded || check.activeDownloadId || check.ollamaModel);
}

export function runsLocally(check: LocalModelCheck): boolean {
  return modelIsHere(check) || check.suggestion.kind === 'suggest';
}

export type LocalCardSize =
  { kind: 'download'; bytes: number } | { kind: 'here' } | { kind: 'too-small' };

export function localCardSize(check: LocalModelCheck): LocalCardSize {
  if (modelIsHere(check)) return { kind: 'here' };
  if (check.suggestion.kind === 'too-small') return { kind: 'too-small' };
  return { kind: 'download', bytes: check.suggestion.model.downloadBytes };
}
