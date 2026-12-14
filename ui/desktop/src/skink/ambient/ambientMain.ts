// Main-process side of listening to a meeting (SKK-166): the judge, the
// reflection and the summary all run on a local model through Ollama, so what was said in
// a meeting never leaves this computer, and no tools are in reach.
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

export type FetchInit = Parameters<typeof fetch>[1];
type Fetch = (url: string, init: FetchInit) => Promise<Response>;

/** The model's reply, or '' (silence) when it can't be reached or fails. */
export async function completeLocally(
  task: AmbientTask,
  prompt: string,
  fetchImpl: Fetch = fetch
): Promise<string> {
  try {
    const response = await fetchImpl(`${OLLAMA_URL}/api/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: AMBIENT_MODELS[task],
        messages: [{ role: 'user', content: prompt }],
        format: 'json',
        stream: false,
        options: { temperature: 0 },
      }),
      signal: AbortSignal.timeout(COMPLETE_TIMEOUT_MS),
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
