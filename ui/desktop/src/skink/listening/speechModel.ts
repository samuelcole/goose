// Listening needs one of goose's local Whisper models. The user's choice for
// dictation always wins, downloaded again if it's gone; only with no choice
// does Skink download `small` and choose it. `small`
// in a timing on synthetic speech transcribed cleanly in well under a second
// a phrase, where `tiny` and `base` both made up words (SKK-264).

export const LISTENING_SPEECH_MODEL = 'small';

export interface SpeechModelDeps {
  listModels: () => Promise<{ id: string; downloaded: boolean }[]>;
  readChoice: () => Promise<unknown>;
  writeChoice: (id: string) => Promise<void>;
  download: (id: string) => Promise<void>;
  progress: (
    id: string
  ) => Promise<{ status: string; progressPercent: number; error?: string | null } | null>;
  sleep?: (ms: number) => Promise<void>;
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** The id of a downloaded speech model goose will transcribe with, downloading one if needed. */
export async function readySpeechModel(
  { listModels, readChoice, writeChoice, download, progress, sleep = wait }: SpeechModelDeps,
  onProgress: (percent: number) => void = () => {}
): Promise<string> {
  const [models, choice] = await Promise.all([listModels(), readChoice()]);
  const downloaded = new Set(models.filter((m) => m.downloaded).map((m) => m.id));
  const chosen =
    typeof choice === 'string' && models.some((m) => m.id === choice) ? choice : undefined;
  const id = chosen ?? LISTENING_SPEECH_MODEL;
  if (!downloaded.has(id)) {
    await download(id);
    for (;;) {
      const state = await progress(id);
      if (!state || state.status === 'completed') break;
      if (state.status !== 'downloading')
        throw new Error(state.error || `The speech model download ${state.status}`);
      onProgress(state.progressPercent);
      await sleep(1_000);
    }
  }
  if (!chosen) await writeChoice(id);
  return id;
}
