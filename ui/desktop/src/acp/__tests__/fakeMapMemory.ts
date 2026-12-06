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
      maps.set(origin, structuredClone(body));
      return true;
    }),
    deleteMap: vi.fn(async (origin: string) => maps.delete(origin)),
  };
  return { maps, memory };
}

export function installFakeMapMemory(backend: MemoryBackend = 'milamem', extra: object = {}) {
  const fake = fakeMapMemory(backend);
  const electron = (window as { electron?: Record<string, unknown> }).electron ?? {};
  Object.defineProperty(window, 'electron', {
    value: { ...electron, ...extra, memory: fake.memory },
    writable: true,
    configurable: true,
  });
  return fake;
}
