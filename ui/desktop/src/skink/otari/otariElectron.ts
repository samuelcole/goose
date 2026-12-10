// Wires Skink's Otari connection into the Electron main process.
import path from 'node:path';
import { app, safeStorage, shell, type IpcMain } from 'electron';
import { registerOtariIpc } from './otariMain';
import { createOtariKeyStore } from './otariKeys';

export function registerSkinkOtari(ipcMain: IpcMain): void {
  registerOtariIpc(
    ipcMain,
    (url) => shell.openExternal(url),
    createOtariKeyStore(
      () => path.join(app.getPath('userData'), 'skink-otari-keys.json'),
      safeStorage
    )
  );
}
