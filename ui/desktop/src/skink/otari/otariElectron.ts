// Wires Skink's Otari connection into the Electron main process.
import path from 'node:path';
import { app, safeStorage, shell, type IpcMain } from 'electron';
import { registerOtariIpc } from './otariMain';
import { createOtariKeyStore } from './otariKeys';
import { registerWebSearchIpc } from '../search/searchMain';

export function registerSkinkOtari(ipcMain: IpcMain): void {
  const keys = createOtariKeyStore(
    () => path.join(app.getPath('userData'), 'skink-otari-keys.json'),
    safeStorage
  );
  registerOtariIpc(ipcMain, (url) => shell.openExternal(url), keys);
  registerWebSearchIpc(ipcMain, keys);
}
