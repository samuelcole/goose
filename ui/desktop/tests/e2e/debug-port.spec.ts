import { Browser, chromium } from '@playwright/test';
import { createConnection } from 'net';
import { test, expect } from './fixtures';

// Another session's e2e run, or a hand-driven app, may hold the old fixed
// debug port 9222. The fixture must still open and drive its own app.

const CONTESTED_PORT = 9222;

function listening(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = createConnection({ host: '127.0.0.1', port });
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => resolve(false));
  });
}

let otherApp: Browser | null = null;

test.beforeAll(async () => {
  otherApp = await chromium.launch({ args: [`--remote-debugging-port=${CONTESTED_PORT}`] });
  expect(await listening(CONTESTED_PORT)).toBe(true);
});

test.afterAll(async () => {
  await otherApp?.close();
});

test('the app opens on its own profile while another app holds port 9222', async ({
  goosePage: page,
}) => {
  await expect(page.getByRole('heading', { name: 'Welcome to Skink' })).toBeVisible();
});
