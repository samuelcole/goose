import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test, expect } from './fixtures';

// SKK-196: a pane's initial about:blank, and the one it's forced back to when
// it reaches a non-pane address, are never pages anyone asked to see. Neither
// should ever be a stop on Back, in the running app.

const PAGES: Record<string, string> = {
  '/first': '<!doctype html><title>First</title><p>The first real page.</p>',
  '/second': '<!doctype html><title>Second</title><p>The second real page.</p>',
};

let server: Server;
let origin: string;

test.beforeAll(async () => {
  server = createServer((request, response) => {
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

test.describe('the web pane never goes Back to its about:blank', () => {
  test.use({ gooseConfig: 'GOOSE_PROVIDER: ollama\nGOOSE_MODEL: e2e-unused\n' });

  test('disables Back on the first real page, then lands on it from the second', async ({
    goosePage: page,
  }) => {
    await page.getByTestId('web-pane-open').click();
    const address = page.getByTestId('web-pane-address');
    const back = page.getByRole('button', { name: 'Back' });
    await expect(address).toBeVisible();

    await address.fill(`${origin}/first`);
    await address.press('Enter');
    await expect(address).toHaveValue(`${origin}/first`);
    await expect(back).toBeDisabled();

    await address.fill(`${origin}/second`);
    await address.press('Enter');
    await expect(address).toHaveValue(`${origin}/second`);
    await expect(back).toBeEnabled();

    await back.click();
    await expect(address).toHaveValue(`${origin}/first`);
    await expect(back).toBeDisabled();
  });
});
