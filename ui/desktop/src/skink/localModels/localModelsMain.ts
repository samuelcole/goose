// Main-process side of suggesting one local model that fits this computer
// (SuggestedLocalModel.tsx): how much memory and disk this computer has, and
// which Ollama models it already has installed. Runs here, not the
// renderer, because it reads the filesystem and probes a local port.
import fs from 'node:fs';
import os from 'node:os';
import type { IpcMain } from 'electron';
import { OLLAMA_URL } from './catalog';

export interface LocalModelsMachineInfo {
  totalMemoryBytes: number;
  freeDiskBytes: number;
}

const OLLAMA_TIMEOUT_MS = 1_000;

export async function getMachineInfo(): Promise<LocalModelsMachineInfo> {
  const stats = await fs.promises.statfs(os.homedir());
  return {
    totalMemoryBytes: os.totalmem(),
    freeDiskBytes: stats.bavail * stats.bsize,
  };
}

async function getOllamaJson(path: string): Promise<unknown> {
  const response = await fetch(`${OLLAMA_URL}${path}`, {
    signal: AbortSignal.timeout(OLLAMA_TIMEOUT_MS),
  });
  return response.ok ? response.json() : null;
}

// Something else can hold Ollama's port. Ollama reports its version; other
// servers there are left alone. A program set on posing as Ollama can still
// pass, as with any local address.
async function isOllama(): Promise<boolean> {
  const body = (await getOllamaJson('/api/version')) as { version?: unknown } | null;
  return typeof body?.version === 'string' && body.version.length > 0;
}

/** Never throws: Ollama not running, or not answering, is just no models. */
export async function listInstalledOllamaModels(): Promise<string[]> {
  try {
    if (!(await isOllama())) return [];
    const body = (await getOllamaJson('/api/tags')) as { models?: { name?: unknown }[] } | null;
    return (body?.models ?? [])
      .map((model) => model.name)
      .filter((name): name is string => typeof name === 'string' && name.length > 0);
  } catch {
    return [];
  }
}

export const LOCAL_MODELS_IPC = {
  machineInfo: 'skink-local-models:machine-info',
  ollamaModels: 'skink-local-models:ollama-models',
} as const;

export function registerLocalModelsIpc(ipcMain: IpcMain): void {
  ipcMain.handle(LOCAL_MODELS_IPC.machineInfo, () => getMachineInfo());
  ipcMain.handle(LOCAL_MODELS_IPC.ollamaModels, () => listInstalledOllamaModels());
}
