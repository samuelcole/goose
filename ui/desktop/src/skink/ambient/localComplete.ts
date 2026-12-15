// Background model calls that stay on this computer (SKK-264): judging,
// reflecting on and summarizing what Skink hears run on goose's own local
// engine, named explicitly, so nothing goes to the provider the user
// configured, whatever it is. There are no tools in reach, and no session.
// The model is the user's chat model when that's a downloaded local one,
// otherwise one Skink suggests, otherwise any downloaded local model.

import { SUGGESTED_LOCAL_MODELS } from '../localModels/catalog';

export type AmbientTask = 'judge' | 'reflect' | 'summarize';

interface LocalModel {
  id: string;
  status: { state: string };
}

export interface LocalCompleteDeps {
  listModels: () => Promise<LocalModel[]>;
  complete: (request: {
    messages: { role: 'user'; text: string }[];
    localModel: string;
  }) => Promise<{ text: string }>;
  /** The chat provider and model the user chose. */
  configuredModel: () => Promise<{ providerId: string | null; modelId: string | null }>;
}

// A summary reads the whole conversation, so it gets longer to answer.
const TIMEOUT_MS: Record<AmbientTask, number> = {
  judge: 2 * 60_000,
  reflect: 2 * 60_000,
  summarize: 5 * 60_000,
};

const SUGGESTED = new Set(SUGGESTED_LOCAL_MODELS.map((m) => m.spec));
const LOCAL_PROVIDER = 'local';

/** The model's reply, or '' (silence) when there's no local model, or it fails or is too slow. */
export function createLocalCompleter({ listModels, complete, configuredModel }: LocalCompleteDeps) {
  return async (task: AmbientTask, prompt: string): Promise<string> => {
    try {
      const downloaded = (await listModels()).filter((m) => m.status.state === 'Downloaded');
      const chosen = await configuredModel().catch(() => null);
      const model =
        (chosen?.providerId === LOCAL_PROVIDER &&
          downloaded.find((m) => m.id === chosen.modelId)) ||
        downloaded.find((m) => SUGGESTED.has(m.id)) ||
        downloaded[0];
      if (!model) return '';
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<{ text: string }>((resolve) => {
        timer = setTimeout(() => resolve({ text: '' }), TIMEOUT_MS[task]);
      });
      try {
        const { text } = await Promise.race([
          complete({ messages: [{ role: 'user', text: prompt }], localModel: model.id }),
          timeout,
        ]);
        return text;
      } finally {
        clearTimeout(timer);
      }
    } catch {
      return '';
    }
  };
}
