import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createMemoryRuntime,
  type MemoryRuntimeStatus,
  type RuntimeProcess,
  type SpawnRuntimeProcess,
} from './memoryRuntime';

interface FakeProcess extends RuntimeProcess {
  command: string;
  args: string[];
  env: Record<string, string>;
  killed: boolean;
  write: (line: string) => void;
  finish: (code: number) => void;
}

function fakeSpawner() {
  const spawned: FakeProcess[] = [];
  const spawn: SpawnRuntimeProcess = (command, args, env) => {
    const stderr = new PassThrough();
    const events = new EventEmitter();
    const proc: FakeProcess = {
      command,
      args,
      env,
      killed: false,
      stderr,
      onExit: (listener) => {
        events.once('exit', listener);
      },
      kill: () => {
        proc.killed = true;
        events.emit('exit', null);
      },
      write: (line) => stderr.write(`${line}\n`),
      finish: (code) => events.emit('exit', code),
    };
    spawned.push(proc);
    return proc;
  };
  return { spawn, spawned };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

let root: string;
let resourceDir: string;
let runtimeDir: string;
let storageDir: string;

function writeResources(lock = 'version = 1\n') {
  fs.mkdirSync(path.join(resourceDir, 'bin'), { recursive: true });
  fs.writeFileSync(path.join(resourceDir, 'bin', 'uv'), '');
  fs.writeFileSync(path.join(resourceDir, 'pyproject.toml'), '');
  fs.writeFileSync(path.join(resourceDir, 'uv.lock'), lock);
}

function makeRuntime(spawn: SpawnRuntimeProcess, env: Record<string, string | undefined> = {}) {
  return createMemoryRuntime({
    resourceDir,
    runtimeDir,
    storageDir,
    env: { HOME: '/Users/someone', ...env },
    spawn,
    logger: { info: () => {}, error: () => {} },
  });
}

function fakeInstalledServer() {
  const bin = path.join(runtimeDir, 'venv', 'bin');
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, 'skink-memory'), '');
  fs.writeFileSync(path.join(bin, 'python'), '');
}

async function runFullInstall(runtime: ReturnType<typeof makeRuntime>, spawned: FakeProcess[]) {
  runtime.ensureInstalled();
  await flush();
  fakeInstalledServer();
  spawned[0].finish(0);
  await flush();
  spawned[1].finish(0);
  await flush();
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'skink-runtime-'));
  resourceDir = path.join(root, 'resources');
  runtimeDir = path.join(root, 'runtime');
  storageDir = path.join(root, 'storage');
  writeResources();
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe('memory runtime', () => {
  it('is not installed on a fresh machine', () => {
    const { spawn } = fakeSpawner();
    expect(makeRuntime(spawn).status()).toEqual({ state: 'not-installed' });
  });

  it('installs with the shipped uv into its own folder, with no git, cache or credentials', async () => {
    const { spawn, spawned } = fakeSpawner();
    const runtime = makeRuntime(spawn, {
      PATH: '/opt/homebrew/bin:/usr/bin:/bin',
      ANTHROPIC_API_KEY: 'sk-secret',
      UV_INDEX_URL: 'https://elsewhere.example',
    });

    runtime.ensureInstalled();
    await flush();

    expect(spawned).toHaveLength(1);
    const sync = spawned[0];
    expect(sync.command).toBe(path.join(resourceDir, 'bin', 'uv'));
    expect(sync.args).toEqual(['sync', '--frozen', '--project', resourceDir]);
    expect(sync.env).toEqual({
      HOME: '/Users/someone',
      PATH: '/usr/bin:/bin',
      UV_PROJECT_ENVIRONMENT: path.join(runtimeDir, 'venv'),
      UV_PYTHON_INSTALL_DIR: path.join(runtimeDir, 'python'),
      UV_PYTHON_PREFERENCE: 'only-managed',
      UV_NO_CACHE: '1',
      UV_NO_CONFIG: '1',
    });
  });

  it('then downloads the embedding model into memory storage, and only then is installed', async () => {
    const { spawn, spawned } = fakeSpawner();
    const runtime = makeRuntime(spawn);
    const seen: MemoryRuntimeStatus[] = [];
    runtime.onStatus((status) => seen.push(status));

    runtime.ensureInstalled();
    await flush();
    fakeInstalledServer();
    spawned[0].finish(0);
    await flush();

    expect(spawned).toHaveLength(2);
    const model = spawned[1];
    expect(model.command).toBe(path.join(runtimeDir, 'venv', 'bin', 'python'));
    expect(model.args.join(' ')).toContain('sentence-transformers/all-MiniLM-L6-v2');
    expect(model.env.HF_HOME).toBe(path.join(storageDir, 'hf-cache'));
    expect(model.env.PATH).toBe('/usr/bin:/bin');
    expect(runtime.status()).toEqual({ state: 'installing', step: 'model' });

    model.finish(0);
    await flush();

    expect(runtime.status()).toEqual({ state: 'installed' });
    expect(seen.at(-1)).toEqual({ state: 'installed' });
    expect(runtime.serverBinary()).toBe(path.join(runtimeDir, 'venv', 'bin', 'skink-memory'));
  });

  it('reports Python first, then packages, as uv moves on', async () => {
    const { spawn, spawned } = fakeSpawner();
    const runtime = makeRuntime(spawn);

    runtime.ensureInstalled();
    await flush();
    expect(runtime.status()).toEqual({ state: 'installing', step: 'python' });

    spawned[0].write('Downloading cpython-3.12.13-macos-aarch64-none (download) (16.2MiB)');
    await flush();
    expect(runtime.status()).toEqual({ state: 'installing', step: 'python' });

    spawned[0].write('Creating virtual environment at: /x/venv');
    spawned[0].write('Downloading torch (70.1MiB)');
    await flush();
    expect(runtime.status()).toEqual({ state: 'installing', step: 'packages' });
  });

  it('stays installed across restarts while the shipped lock is unchanged', async () => {
    const { spawn, spawned } = fakeSpawner();
    await runFullInstall(makeRuntime(spawn), spawned);

    expect(makeRuntime(fakeSpawner().spawn).status()).toEqual({ state: 'installed' });
  });

  it('needs installing again when an app update ships a different lock', async () => {
    const { spawn, spawned } = fakeSpawner();
    await runFullInstall(makeRuntime(spawn), spawned);

    writeResources('version = 2\n');

    expect(makeRuntime(fakeSpawner().spawn).status()).toEqual({ state: 'not-installed' });
  });

  it('starts one install however often it is asked', async () => {
    const { spawn, spawned } = fakeSpawner();
    const runtime = makeRuntime(spawn);

    runtime.ensureInstalled();
    runtime.ensureInstalled();
    await flush();
    runtime.ensureInstalled();
    await flush();

    expect(spawned).toHaveLength(1);
  });

  it('fails visibly, and only an explicit retry starts again, from a clean folder', async () => {
    const { spawn, spawned } = fakeSpawner();
    const runtime = makeRuntime(spawn);

    runtime.ensureInstalled();
    await flush();
    fakeInstalledServer();
    spawned[0].finish(1);
    await flush();

    expect(runtime.status()).toEqual({ state: 'failed' });
    runtime.ensureInstalled();
    await flush();
    expect(spawned).toHaveLength(1);

    runtime.retry();
    await flush();
    expect(spawned).toHaveLength(2);
    expect(fs.existsSync(path.join(runtimeDir, 'venv'))).toBe(false);
    expect(runtime.status()).toEqual({ state: 'installing', step: 'python' });
  });

  it('fails when the model download fails, and is not marked installed', async () => {
    const { spawn, spawned } = fakeSpawner();
    const runtime = makeRuntime(spawn);

    runtime.ensureInstalled();
    await flush();
    fakeInstalledServer();
    spawned[0].finish(0);
    await flush();
    spawned[1].finish(1);
    await flush();

    expect(runtime.status()).toEqual({ state: 'failed' });
    expect(makeRuntime(fakeSpawner().spawn).status()).toEqual({ state: 'not-installed' });
  });

  it('cancelling stops the download and goes back to not installed', async () => {
    const { spawn, spawned } = fakeSpawner();
    const runtime = makeRuntime(spawn);

    runtime.ensureInstalled();
    await flush();
    await runtime.cancel();

    expect(spawned[0].killed).toBe(true);
    expect(runtime.status()).toEqual({ state: 'not-installed' });
  });

  it('fails visibly when its folder cannot be written, instead of installing forever', async () => {
    fs.writeFileSync(runtimeDir, 'not a folder');
    const { spawn, spawned } = fakeSpawner();
    const runtime = makeRuntime(spawn);

    runtime.ensureInstalled();
    await flush();

    expect(spawned).toHaveLength(0);
    expect(runtime.status()).toEqual({ state: 'failed' });
  });

  it('fails without spawning when the app was packaged without the runtime', async () => {
    fs.rmSync(resourceDir, { recursive: true, force: true });
    const { spawn, spawned } = fakeSpawner();
    const runtime = makeRuntime(spawn);

    runtime.ensureInstalled();
    await flush();

    expect(spawned).toHaveLength(0);
    expect(runtime.status()).toEqual({ state: 'failed' });
  });
});
