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

const OLLAMA_TAGS_URL = `${OLLAMA_URL}/api/tags`;
const OLLAMA_TIMEOUT_MS = 1_000;

export async function getMachineInfo(): Promise<LocalModelsMachineInfo> {
  const stats = await fs.promises.statfs(os.homedir());
  return {
    totalMemoryBytes: os.totalmem(),
    freeDiskBytes: stats.bavail * stats.bsize,
  };
}

interface OllamaTagsResponse {
  models?: { name?: unknown }[];
}

/** Never throws: Ollama not running, or not answering, is just no models. */
export async function listInstalledOllamaModels(): Promise<string[]> {
  try {
    const response = await fetch(OLLAMA_TAGS_URL, {
      signal: AbortSignal.timeout(OLLAMA_TIMEOUT_MS),
    });
    if (!response.ok) return [];
    const body = (await response.json()) as OllamaTagsResponse;
    return (body.models ?? [])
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
