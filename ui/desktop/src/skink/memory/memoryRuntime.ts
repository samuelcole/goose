// Installs Skink's memory server in a packaged app (distro/memory.md). The
// app ships uv and a locked project (scripts/prepare-memory-runtime.mjs);
// turning memory on downloads Python, the packages and the embedding model
// into the app's own folder, so the app stays small and nobody who leaves
// memory off pays for it.
import { spawn as spawnChild } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Readable } from 'node:stream';
import type { MemoryInstallStatus } from './types';

export type MemoryRuntimeStatus = MemoryInstallStatus;

export interface RuntimeProcess {
  stderr: Readable | null;
  onExit: (listener: (code: number | null) => void) => void;
  kill: () => void;
}

export type SpawnRuntimeProcess = (
  command: string,
  args: string[],
  env: Record<string, string>
) => RuntimeProcess;

export interface MemoryRuntimeLogger {
  info: (...args: unknown[]) => void;
  error: (...args: unknown[]) => void;
}

export interface MemoryRuntimeOptions {
  /** The shipped project: bin/uv, pyproject.toml, uv.lock, wheels/. */
  resourceDir: string;
  /** Where Python and the environment are installed. */
  runtimeDir: string;
  /** The memory server's storage; the model cache lives in it, as the server expects. */
  storageDir: string;
  env: Record<string, string | undefined>;
  spawn?: SpawnRuntimeProcess;
  logger?: MemoryRuntimeLogger;
}

export interface MemoryRuntime {
  status: () => MemoryRuntimeStatus;
  serverBinary: () => string;
  /** Starts an install only from 'not-installed'; a failure waits for retry(). */
  ensureInstalled: () => void;
  retry: () => void;
  cancel: () => Promise<void>;
  onStatus: (listener: (status: MemoryRuntimeStatus) => void) => () => void;
}

const EMBEDDING_MODEL_REPO = 'sentence-transformers/all-MiniLM-L6-v2';
const MAX_LOG_LINES = 200;
// The tools the install needs are all in the runtime it installs; a narrow
// PATH keeps a developer's git, Python or uv config out of it.
const INSTALL_PATH = '/usr/bin:/bin';

const defaultSpawn: SpawnRuntimeProcess = (command, args, env) => {
  const child = spawnChild(command, args, { env, stdio: ['ignore', 'ignore', 'pipe'] });
  return {
    stderr: child.stderr,
    onExit: (listener) => {
      child.once('error', () => listener(null));
      child.once('exit', (code) => listener(code));
    },
    kill: () => {
      child.kill();
    },
  };
};

const defaultLogger: MemoryRuntimeLogger = {
  info: (...args) => console.log('[skink-memory runtime]', ...args),
  error: (...args) => console.error('[skink-memory runtime]', ...args),
};

export function createMemoryRuntime(options: MemoryRuntimeOptions): MemoryRuntime {
  const spawn = options.spawn ?? defaultSpawn;
  const logger = options.logger ?? defaultLogger;
  const venvDir = path.join(options.runtimeDir, 'venv');
  const pythonDir = path.join(options.runtimeDir, 'python');
  const markerFile = path.join(options.runtimeDir, 'installed.json');
  const uvBinary = path.join(options.resourceDir, 'bin', 'uv');
  const lockFile = path.join(options.resourceDir, 'uv.lock');
  const listeners = new Set<(status: MemoryRuntimeStatus) => void>();

  let current: MemoryRuntimeStatus = isInstalled()
    ? { state: 'installed' }
    : { state: 'not-installed' };
  let running: RuntimeProcess | null = null;
  let generation = 0;

  function shippedLockHash(): string | null {
    try {
      return createHash('sha256').update(fs.readFileSync(lockFile)).digest('hex');
    } catch {
      return null;
    }
  }

  function serverBinary(): string {
    return path.join(venvDir, 'bin', 'skink-memory');
  }

  function isInstalled(): boolean {
    const lockHash = shippedLockHash();
    if (!lockHash || !fs.existsSync(serverBinary())) return false;
    try {
      const marker = JSON.parse(fs.readFileSync(markerFile, 'utf8')) as { lockSha256?: unknown };
      return marker.lockSha256 === lockHash;
    } catch {
      return false;
    }
  }

  function setStatus(next: MemoryRuntimeStatus): void {
    current = next;
    for (const listener of listeners) listener(next);
  }

  function run(
    command: string,
    args: string[],
    env: Record<string, string>,
    onLine: (line: string) => void
  ): Promise<boolean> {
    return new Promise((resolve) => {
      const proc = spawn(command, args, env);
      running = proc;
      let buffered = '';
      let logged = 0;
      proc.stderr?.setEncoding('utf8');
      proc.stderr?.on('data', (chunk: string) => {
        buffered += chunk;
        let newline = buffered.indexOf('\n');
        while (newline !== -1) {
          const line = buffered.slice(0, newline);
          buffered = buffered.slice(newline + 1);
          if (logged < MAX_LOG_LINES) {
            logger.info(line);
            logged += 1;
          }
          onLine(line);
          newline = buffered.indexOf('\n');
        }
      });
      proc.onExit((code) => {
        if (running === proc) running = null;
        resolve(code === 0);
      });
    });
  }

  function baseEnv(): Record<string, string> {
    const env: Record<string, string> = {};
    if (options.env.HOME) env.HOME = options.env.HOME;
    env.PATH = INSTALL_PATH;
    return env;
  }

  async function install(): Promise<void> {
    const mine = ++generation;
    try {
      await runInstall(mine);
    } catch (error) {
      if (mine !== generation) return;
      logger.error('installing memory failed', error);
      setStatus({ state: 'failed' });
    }
  }

  async function runInstall(mine: number): Promise<void> {
    const stillMine = () => mine === generation;
    setStatus({ state: 'installing', step: 'python' });

    const lockHash = shippedLockHash();
    if (!lockHash || !fs.existsSync(uvBinary)) {
      logger.error('this build has no memory runtime to install');
      setStatus({ state: 'failed' });
      return;
    }

    fs.rmSync(markerFile, { force: true });
    fs.rmSync(venvDir, { recursive: true, force: true });
    fs.mkdirSync(options.runtimeDir, { recursive: true });

    let sawEnvironment = false;
    const synced = await run(
      uvBinary,
      ['sync', '--frozen', '--project', options.resourceDir],
      {
        ...baseEnv(),
        UV_PROJECT_ENVIRONMENT: venvDir,
        UV_PYTHON_INSTALL_DIR: pythonDir,
        UV_PYTHON_PREFERENCE: 'only-managed',
        UV_NO_CACHE: '1',
        UV_NO_CONFIG: '1',
      },
      (line) => {
        if (/virtual environment/i.test(line)) sawEnvironment = true;
        if (sawEnvironment && stillMine() && current.state === 'installing') {
          if (current.step === 'python') setStatus({ state: 'installing', step: 'packages' });
        }
      }
    );
    if (!stillMine()) return;
    if (!synced) {
      logger.error('installing the memory packages failed');
      setStatus({ state: 'failed' });
      return;
    }

    setStatus({ state: 'installing', step: 'model' });
    const fetched = await run(
      path.join(venvDir, 'bin', 'python'),
      [
        '-c',
        `from sentence_transformers import SentenceTransformer; SentenceTransformer(${JSON.stringify(EMBEDDING_MODEL_REPO)})`,
      ],
      { ...baseEnv(), HF_HOME: path.join(options.storageDir, 'hf-cache') },
      () => {}
    );
    if (!stillMine()) return;
    if (!fetched) {
      logger.error('downloading the embedding model failed');
      setStatus({ state: 'failed' });
      return;
    }

    fs.writeFileSync(markerFile, JSON.stringify({ lockSha256: lockHash }));
    setStatus({ state: 'installed' });
  }

  function ensureInstalled(): void {
    if (current.state !== 'not-installed') return;
    void install();
  }

  function retry(): void {
    if (current.state !== 'failed') return;
    void install();
  }

  async function cancel(): Promise<void> {
    if (current.state !== 'installing') return;
    generation += 1;
    const proc = running;
    running = null;
    proc?.kill();
    setStatus({ state: 'not-installed' });
  }

  return {
    status: () => current,
    serverBinary,
    ensureInstalled,
    retry,
    cancel,
    onStatus: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
