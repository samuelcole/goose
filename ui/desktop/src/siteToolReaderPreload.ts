// The one way out of a reading-only tool's window (siteToolReader.ts): a call
// main answers, or refuses, for that window alone.
import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('skinkReader', {
  call: (op: string, arg?: unknown): Promise<unknown> =>
    ipcRenderer.invoke('site-tools:reader', op, arg),
});
