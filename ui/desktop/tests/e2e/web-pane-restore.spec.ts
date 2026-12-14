import { rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Page } from '@playwright/test';
import { expect, launchGoose, makeProfile, test, type LaunchedGoose } from './fixtures';

// Quitting the app and opening a chat again brings back the page its web pane
// showed; a chat whose pane was closed stays closed.

const PAGES: Record<string, string> = {
  '/kept': '<!doctype html><title>Kept</title><p>The page left open.</p>',
  '/closed': '<!doctype html><title>Closed</title><p>The page whose pane was closed.</p>',
};

let server: Server;
let origin: string;
const requests: string[] = [];

test.beforeAll(async () => {
  server = createServer((request, response) => {
    requests.push(request.url ?? '');
    const body = PAGES[request.url ?? ''];
    response.writeHead(body ? 200 : 404, { 'content-type': 'text/html' });
    response.end(body ?? 'not found');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

test.afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

async function openChatWithPage(page: Page, path: string): Promise<string> {
  // A chat already shown stays mounted, hidden, with its own open button: wait
  // for it to hide, so the click lands on the Hub's.
  const shownChatButton = page.url().includes('resumeSessionId')
    ? await page.getByTestId('web-pane-open').filter({ visible: true }).elementHandle()
    : null;
  await page.evaluate(() => {
    window.location.hash = '#/';
  });
  await shownChatButton?.waitForElementState('hidden');
  await page.getByTestId('web-pane-open').filter({ visible: true }).click();
  const address = page.getByTestId('web-pane-address').filter({ visible: true });
  await expect(address).toBeVisible();
  await address.fill(`${origin}${path}`);
  await address.press('Enter');
  await expect(address).toHaveValue(`${origin}${path}`);
  await expect.poll(() => requests.filter((url) => url === path).length).toBe(1);
  const sessionId = new URL(page.url().replace('#', '')).searchParams.get('resumeSessionId');
  expect(sessionId).toBeTruthy();
  return sessionId!;
}

// What the sidebar does when the user picks a chat.
async function reopenChat(page: Page, sessionId: string): Promise<void> {
  await page.evaluate((id) => {
    window.location.hash = `#/pair?resumeSessionId=${encodeURIComponent(id)}`;
  }, sessionId);
  await expect(page.getByTestId('chat-input')).toBeVisible({ timeout: 30_000 });
}

test.describe('a chat’s web pane after a restart', () => {
  test.setTimeout(300_000);

  test('shows the page left open, and leaves a closed pane closed', async () => {
    const dataRoot = makeProfile('GOOSE_PROVIDER: ollama\nGOOSE_MODEL: e2e-unused\n');
    let app: LaunchedGoose | null = null;
    try {
      app = await launchGoose(dataRoot);
      const closedChat = await openChatWithPage(app.page, '/closed');
      await app.page.getByTestId('web-pane-close').click();
      await expect(app.page.getByTestId('web-pane-address')).toHaveCount(0);
      const keptChat = await openChatWithPage(app.page, '/kept');
      await app.close();
      app = null;

      app = await launchGoose(dataRoot);

      await reopenChat(app.page, closedChat);
      // Give a restore the time it would take to show.
      await app.page.waitForTimeout(3000);
      await expect(app.page.getByTestId('web-pane-address')).toHaveCount(0);
      expect(requests.filter((url) => url === '/closed')).toHaveLength(1);

      await reopenChat(app.page, keptChat);
      await expect(app.page.getByTestId('web-pane-address')).toHaveValue(`${origin}/kept`, {
        timeout: 30_000,
      });
      await expect.poll(() => requests.filter((url) => url === '/kept').length).toBe(2);
    } finally {
      await app?.close();
      rmSync(dataRoot, { recursive: true, force: true });
    }
  });
});
