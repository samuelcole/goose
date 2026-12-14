import { test as base, Page, Browser, chromium } from '@playwright/test';
import { exec, spawn, ChildProcess } from 'child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { createConnection } from 'net';
import { tmpdir } from 'os';
import { join } from 'path';
import { promisify } from 'util';

const execAsync = promisify(exec);

function portInUse(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = createConnection({ host: '127.0.0.1', port });
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => resolve(false));
  });
}

// Chromium writes the debug port it bound to this file in its user data dir.
// Reading it from this launch's own profile means the fixture can only reach
// its own app, however many other apps hold debug ports.
function boundDebugPort(profile: string): number | null {
  try {
    const port = Number(readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]);
    return port > 0 ? port : null;
  } catch {
    return null;
  }
}

async function waitForPortFree(port: number, timeoutMs: number) {
  const deadline = Date.now() + timeoutMs;
  while (await portInUse(port)) {
    if (Date.now() > deadline) {
      throw new Error(`Port ${port} is still in use by another app`);
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

type Machine = { totalMemoryBytes: number; freeDiskBytes: number; ollamaModels?: string[] };

type GooseTestFixtures = {
  /** goose's config.yaml for the throwaway profile; unset starts at onboarding. */
  gooseConfig: string | undefined;
  /** A stand-in computer for onboarding's local model check (localModelsMain.ts's machineStandIn). */
  machine: Machine | undefined;
  goosePage: Page;
};

export interface LaunchedGoose {
  page: Page;
  /** Stops the app and waits for it to let go of its profile, which stays. */
  close: () => Promise<void>;
}

/**
 * A throwaway profile: its own Electron user data dir, GOOSE_PATH_ROOT,
 * XDG_CONFIG_HOME and Hugging Face cache, under one directory the caller
 * removes. Nothing reads or writes the real app's data or downloaded models.
 */
export function makeProfile(gooseConfig?: string): string {
  const dataRoot = mkdtempSync(join(tmpdir(), 'goose-e2e-'));
  if (gooseConfig !== undefined) {
    mkdirSync(join(dataRoot, 'goose', 'config'), { recursive: true });
    writeFileSync(join(dataRoot, 'goose', 'config', 'config.yaml'), gooseConfig);
  }
  return dataRoot;
}

/**
 * Starts the app on a profile from makeProfile, with the keyring off. Launch
 * it again on the same profile to check what survives a restart.
 */
export async function launchGoose(dataRoot: string, machine?: Machine): Promise<LaunchedGoose> {
  let appProcess: ChildProcess | null = null;
  let browser: Browser | null = null;
  let debugPort: number | null = null;

  const close = async () => {
    if (browser) {
      await browser.close().catch(console.error);
    }
    if (!appProcess?.pid) return;
    try {
      if (process.platform === 'win32') {
        // On Windows, kill the entire process tree
        await execAsync(`taskkill /F /T /PID ${appProcess.pid}`);
      } else {
        // On Unix, kill the entire process group
        try {
          // First try SIGTERM for graceful shutdown
          process.kill(-appProcess.pid, 'SIGTERM');
          await new Promise((resolve) => setTimeout(resolve, 2000));
        } catch {
          // Process might already be dead
        }
        // Then SIGKILL if still running
        try {
          process.kill(-appProcess.pid, 'SIGKILL');
        } catch {
          // Process already exited
        }
      }
      // The app may still be exiting; don't reuse or delete its profile under it.
      if (debugPort) {
        await waitForPortFree(debugPort, 30_000);
      }
      console.log('Cleaned up app process');
    } catch (error) {
      if (
        error instanceof Error &&
        !('code' in error && error.code === 'ESRCH') &&
        !error.message.includes('No such process')
      ) {
        console.error('Error killing app process:', error);
      }
    }
  };

  try {
    // Use detached mode on Unix to create a process group we can kill together.
    // Without --user-data-dir the app opens the real user data dir, and
    // goose's data and keychain item under it.
    // One `--` only: pnpm forwards it, and Electron ignores flags after a second.
    appProcess = spawn('pnpm', ['run', 'start-gui', '--', `--user-data-dir=${join(dataRoot, 'electron')}`], {
      cwd: join(__dirname, '../..'),
      stdio: 'pipe',
      detached: process.platform !== 'win32',
      env: {
        ...process.env,
        GOOSE_PATH_ROOT: join(dataRoot, 'goose'),
        XDG_CONFIG_HOME: join(dataRoot, 'config'),
        HF_HOME: join(dataRoot, 'huggingface'),
        ...(machine ? { SKINK_E2E_MACHINE: JSON.stringify(machine) } : {}),
        GOOSE_DISABLE_KEYRING: '1',
        ELECTRON_IS_DEV: '1',
        NODE_ENV: 'development',
        GOOSE_ALLOWLIST_BYPASS: 'true',
        ENABLE_PLAYWRIGHT: 'true',
        // 0: the app binds a free port, so concurrent runs never share one.
        PLAYWRIGHT_DEBUG_PORT: '0',
        RUST_LOG: 'info', // Enable info-level logging for goosed backend
      }
    });

    // Log process output for debugging
    if (process.env.DEBUG_TESTS) {
      appProcess.stdout?.on('data', (data) => {
        console.log('App stdout:', data.toString());
      });

      appProcess.stderr?.on('data', (data) => {
        console.log('App stderr:', data.toString());
      });
    }

    // start-gui builds the ACP client and the renderer before Electron opens CDP.
    const profile = join(dataRoot, 'electron');
    // A relaunch must read this launch's port, not the last one's.
    rmSync(join(profile, 'DevToolsActivePort'), { force: true });
    console.log(`Waiting for Electron app to write its debug port to ${profile}...`);
    const maxRetries = 1200; // 1200 retries * 100ms = 120 seconds max
    const retryDelay = 100;
    let lastError = 'no DevToolsActivePort yet';

    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      debugPort = boundDebugPort(profile);
      if (debugPort) {
        try {
          browser = await chromium.connectOverCDP(`http://127.0.0.1:${debugPort}`);
          console.log(`Connected to Electron app on port ${debugPort} (~${(attempt * retryDelay) / 1000}s)`);
          break;
        } catch (error) {
          lastError = error instanceof Error ? error.message : String(error);
        }
      }
      await new Promise((resolve) => setTimeout(resolve, retryDelay));
    }

    if (!browser) {
      throw new Error(
        `The app didn't open a debug port in its throwaway profile ${profile} within ${(maxRetries * retryDelay) / 1000}s ` +
          `(it may have ignored --user-data-dir). Last error: ${lastError}`
      );
    }

    // Wait for Electron to create its first window after the CDP endpoint is up.
    let page: Page | null = null;
    for (let attempt = 1; attempt <= 100; attempt++) {
      const contexts = browser.contexts();
      page = contexts.flatMap((context) => context.pages())[0] ?? null;
      if (page) {
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }

    if (!page) {
      throw new Error('No windows/pages found');
    }

    // Wait for page to be ready
    await page.waitForLoadState('domcontentloaded');

    // Try to wait for networkidle
    try {
      await page.waitForLoadState('networkidle', { timeout: 10000 });
    } catch {
      console.log('NetworkIdle timeout (likely due to MCP activity), continuing...');
    }

    // Wait for React app to be ready
    await page.waitForFunction(() => {
      const root = document.getElementById('root');
      return root && root.children.length > 0;
    }, { timeout: 30000 });

    return { page, close };
  } catch (error) {
    await close();
    throw error;
  }
}

/**
 * Test-scoped fixture that launches a fresh Electron app for EACH test, on a
 * throwaway profile (makeProfile), so every test starts as a first launch.
 *
 * Usage:
 *   import { test, expect } from './fixtures';
 *
 *   test.use({ gooseConfig: 'GOOSE_PROVIDER: ollama\nGOOSE_MODEL: e2e\n' }); // skip onboarding
 *   test('my test', async ({ goosePage }) => {
 *     await goosePage.waitForSelector('[data-testid="chat-input"]');
 *   });
 */
export const test = base.extend<GooseTestFixtures>({
  gooseConfig: [undefined, { option: true }],
  machine: [undefined, { option: true }],
  // Its own timeout, so a cold start (building the renderer) isn't charged to the test.
  goosePage: [async ({ gooseConfig, machine }, providePage, testInfo) => {
    console.log(`Launching fresh Electron app for test: ${testInfo.title}`);
    const dataRoot = makeProfile(gooseConfig);
    let app: LaunchedGoose | null = null;
    try {
      app = await launchGoose(dataRoot, machine);
      console.log('App ready, starting test...');
      await providePage(app.page);
    } finally {
      console.log('Cleaning up Electron app for this test...');
      await app?.close();
      rmSync(dataRoot, { recursive: true, force: true });
    }
  }, { timeout: 180_000 }],
});

export { expect } from '@playwright/test';
