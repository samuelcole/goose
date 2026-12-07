// Its own file: mocking rename for the whole module would break the other tests.
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { installWebSearchSkill } from './webSearchSkill';

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, rename: vi.fn().mockRejectedValue(new Error('disk full')) };
});

let configDir: string | undefined;

afterEach(async () => {
  if (configDir) await rm(configDir, { recursive: true, force: true });
});

it('leaves no temporary file behind when moving it into place fails', async () => {
  configDir = await mkdtemp(path.join(tmpdir(), 'skink-skill-'));

  await expect(installWebSearchSkill(configDir)).rejects.toThrow('disk full');
  expect(await readdir(path.join(configDir, 'skills', 'web-search'))).toEqual([]);
});
