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

export interface MachineStandIn extends LocalModelsMachineInfo {
  ollamaModels: string[];
}

// End-to-end tests stand in a small or a large computer through
// SKINK_E2E_MACHINE, a JSON MachineStandIn, so onboarding's pick can be
// checked on any machine. A packaged app ignores it.
export function machineStandIn(
  env: Record<string, string | undefined>,
  isPackaged: boolean
): MachineStandIn | null {
  const raw = env.SKINK_E2E_MACHINE;
  if (isPackaged || !raw) return null;
  const parsed = JSON.parse(raw) as Partial<MachineStandIn>;
  const { totalMemoryBytes, freeDiskBytes, ollamaModels = [] } = parsed;
  if (typeof totalMemoryBytes !== 'number' || typeof freeDiskBytes !== 'number') {
    throw new Error(`SKINK_E2E_MACHINE needs totalMemoryBytes and freeDiskBytes: ${raw}`);
  }
  return { totalMemoryBytes, freeDiskBytes, ollamaModels };
}

export function registerLocalModelsIpc(
  ipcMain: IpcMain,
  standIn: MachineStandIn | null = null
): void {
  if (standIn) {
    const { ollamaModels, ...machine } = standIn;
    ipcMain.handle(LOCAL_MODELS_IPC.machineInfo, async () => machine);
    ipcMain.handle(LOCAL_MODELS_IPC.ollamaModels, async () => ollamaModels);
    return;
  }
  ipcMain.handle(LOCAL_MODELS_IPC.machineInfo, () => getMachineInfo());
  ipcMain.handle(LOCAL_MODELS_IPC.ollamaModels, () => listInstalledOllamaModels());
}
