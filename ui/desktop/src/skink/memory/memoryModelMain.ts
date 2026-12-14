// The memory server's model calls reach goose through a chat window: goose's
// connection lives in the renderer (memoryModel.ts). Main asks one window and
// takes the answer only from that window, for that request.
import { randomUUID } from 'node:crypto';
import type { BrowserWindow, IpcMain, IpcMainEvent } from 'electron';
import type { MemoryModelRequest } from './types';

// Under the memory server's own wait (distro/memory: SAMPLING_TIMEOUT_S).
export const MEMORY_MODEL_TIMEOUT_MS = 75_000;

type Answer = { text: string } | { error: string };

export function createWindowModel(options: {
  ipcMain: IpcMain;
  pickWindow: () => BrowserWindow | undefined;
  timeoutMs?: number;
}): (request: MemoryModelRequest) => Promise<string> {
  const pending = new Map<string, { sender: unknown; settle: (answer: Answer) => void }>();

  options.ipcMain.on(
    'skink-memory:model-result',
    (event: IpcMainEvent, id: unknown, answer: unknown) => {
      const call = typeof id === 'string' ? pending.get(id) : undefined;
      if (!call || call.sender !== event.sender) return;
      call.settle(answer as Answer);
    }
  );

  return (request) =>
    new Promise<string>((resolve, reject) => {
      const win = options.pickWindow();
      if (!win || win.isDestroyed()) {
        reject(new Error('No window to ask.'));
        return;
      }
      const id = randomUUID();
      const timer = setTimeout(
        () => settle({ error: 'The model did not answer in time.' }),
        options.timeoutMs ?? MEMORY_MODEL_TIMEOUT_MS
      );
      function settle(answer: Answer): void {
        clearTimeout(timer);
        pending.delete(id);
        if (answer && 'text' in answer && typeof answer.text === 'string') resolve(answer.text);
        else
          reject(new Error((answer as { error?: string })?.error ?? 'The model could not answer.'));
      }
      pending.set(id, { sender: win.webContents, settle });
      win.webContents.send('skink-memory:model-request', { id, request });
    });
}
