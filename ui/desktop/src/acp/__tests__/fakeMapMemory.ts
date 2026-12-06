import { vi } from 'vitest';
import type { MemoryBackend } from '../../skink/memory/types';

/** window.electron.memory with an in-memory map store, as the memory server keeps it. */
export function fakeMapMemory(backend: MemoryBackend = 'milamem') {
  const maps = new Map<string, unknown>();
  const memory = {
    getSettings: vi.fn(async () => ({ backend, mode: 'turn' })),
    containsRecalled: vi.fn(async (_sessionId: string, _text: string) => false),
    listMaps: vi.fn(async (): Promise<Record<string, unknown> | null> =>
      backend === 'milamem' ? Object.fromEntries(maps) : null
    ),
    putMap: vi.fn(async (_sessionId: string, origin: string, body: unknown, _source: string) => {
      if (backend !== 'milamem') return false;
      maps.set(origin, JSON.parse(JSON.stringify(body)));
      return true;
    }),
    deleteMap: vi.fn(async (origin: string) => maps.delete(origin)),
  };
  return { maps, memory };
}

export function installFakeMapMemory(backend: MemoryBackend = 'milamem') {
  const fake = fakeMapMemory(backend);
  const holder = window as { electron?: Record<string, unknown> };
  if (holder.electron) holder.electron.memory = fake.memory;
  else holder.electron = { memory: fake.memory };
  return fake;
}
