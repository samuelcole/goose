// Background model calls that stay on this computer (SKK-263, from SKK-166):
// judging what was said, reflecting on it and summarizing it all run on a
// local model through Ollama, so what Skink notices around the user never
// leaves this computer, and no tools are in reach.
import { OLLAMA_URL } from '../localModels/catalog';

export const AMBIENT_MODELS = {
  judge: 'gemma4:e4b',
  reflect: 'qwen3.6:35b',
  summarize: 'gemma4:e4b',
} as const;

export type AmbientTask = keyof typeof AMBIENT_MODELS;

export const AMBIENT_IPC = {
  complete: 'skink-ambient:complete',
} as const;

const COMPLETE_TIMEOUT_MS = 120_000;

// A summary reads the whole conversation, so it gets longer to answer. Left
// to think, the small model ran for minutes on an hour-long meeting, or
// never stopped; without thinking, and capped, it answered in under a minute.
const SUMMARY = { timeoutMs: 5 * 60_000, maxTokens: 600 };

export type FetchInit = Parameters<typeof fetch>[1];
type Fetch = (url: string, init: FetchInit) => Promise<Response>;

/** The model's reply, or '' (silence) when it can't be reached or fails. */
export async function completeLocally(
  task: AmbientTask,
  prompt: string,
  fetchImpl: Fetch = fetch
): Promise<string> {
  const summary = task === 'summarize';
  try {
    const response = await fetchImpl(`${OLLAMA_URL}/api/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: AMBIENT_MODELS[task],
        messages: [{ role: 'user', content: prompt }],
        format: 'json',
        stream: false,
        ...(summary ? { think: false } : {}),
        options: { temperature: 0, ...(summary ? { num_predict: SUMMARY.maxTokens } : {}) },
      }),
      signal: AbortSignal.timeout(summary ? SUMMARY.timeoutMs : COMPLETE_TIMEOUT_MS),
    });
    if (!response.ok) return '';
    const body = (await response.json()) as { message?: { content?: unknown } };
    return typeof body.message?.content === 'string' ? body.message.content : '';
  } catch {
    return '';
  }
}

interface IpcMainLike {
  handle(channel: string, listener: (...args: unknown[]) => unknown): void;
}

export function registerAmbientIpc(ipcMain: IpcMainLike, fetchImpl: Fetch = fetch): void {
  ipcMain.handle(AMBIENT_IPC.complete, async (...args: unknown[]) => {
    const [, task, prompt] = args;
    if (typeof task !== 'string' || !Object.hasOwn(AMBIENT_MODELS, task)) return '';
    if (typeof prompt !== 'string') return '';
    return completeLocally(task as AmbientTask, prompt, fetchImpl);
  });
}
