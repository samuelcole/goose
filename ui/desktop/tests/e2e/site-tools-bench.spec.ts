import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Page } from '@playwright/test';
import { test, expect } from './fixtures';

// A site's own WebMCP tools on the pane's tool bench (distro/web-panes.md,
// "Running your tools yourself"), against a real page in the running app.
// Needs no model: nothing here sends a prompt.

const SHOP_PAGE = `<!doctype html>
<html><head><title>Test shop</title></head>
<body>
<h1>Test shop</h1>
<p id="log">No tool run yet.</p>
<script>
  const log = (t) => (document.getElementById('log').textContent = t);
  function register() {
    const mc = document.modelContext;
    if (!mc) return setTimeout(register, 100);
    mc.registerTool({
      name: 'search_products',
      description: 'Searches the shop. <b>Fast</b>',
      inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
      annotations: { readOnlyHint: true },
      execute: async ({ query }) => {
        log('searched: ' + query);
        return { results: [query + ' (red)', query + ' (blue)'] };
      },
    });
    mc.registerTool({
      name: 'empty_cart',
      description: 'Empties your cart.',
      annotations: { destructiveHint: true },
      execute: async () => {
        log('cart emptied');
        return 'Cart emptied.';
      },
    });
  }
  register();
</script>
</body></html>`;

let server: Server;
let shopUrl: string;

test.beforeAll(async () => {
  server = createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'text/html' });
    response.end(SHOP_PAGE);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  shopUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
});

test.afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

// The web pane's page is its own CDP target, apart from the app's window.
async function shopLog(page: Page): Promise<string | null> {
  const browser = page.context().browser();
  for (const context of browser?.contexts() ?? []) {
    for (const candidate of context.pages()) {
      if (candidate.url().startsWith(shopUrl)) {
        return candidate.evaluate(() => document.getElementById('log')?.textContent ?? null);
      }
    }
  }
  return null;
}

test.describe("a site's own tools on the pane's tool bench", () => {
  test.use({ gooseConfig: 'GOOSE_PROVIDER: ollama\nGOOSE_MODEL: e2e-unused\n' });

  test('offers them once the site is allowed, runs them with no prompt, and takes them away on revoke', async ({
    goosePage: page,
  }) => {
    await page.getByTestId('web-pane-open').click();
    const address = page.getByTestId('web-pane-address');
    await address.fill(shopUrl);
    await address.press('Enter');

    // The site offers its tools only once the user lets it.
    const allow = page.getByRole('button', { name: 'This session' });
    await expect(allow).toBeVisible();
    await expect(page.getByTestId('site-tools-open')).toHaveCount(0);
    await allow.click();
    await page.getByTestId('site-tools-open').click();

    const own = page.getByTestId('site-own-tools');
    await expect(own).toContainText(`From ${new URL(shopUrl).host}`);
    await page.getByTestId('site-tool-search_products').click();
    await expect(page.getByText('Searches the shop. <b>Fast</b>')).toBeVisible();
    await page.getByLabel(/query/).fill('boots');
    await page.getByRole('button', { name: 'Run' }).click();
    await expect(page.getByTestId('site-tools-result')).toContainText('boots (red)');
    await expect.poll(() => shopLog(page)).toBe('searched: boots');
    await page.screenshot({ path: test.info().outputPath('search-run.png') });

    // A tool the site marks destructive asks again, and runs only on yes.
    await page.getByRole('button', { name: 'All tools' }).click();
    await page.getByTestId('site-tool-empty_cart').click();
    await page.getByRole('button', { name: 'Run' }).click();
    await expect(page.getByTestId('site-tools-confirm')).toBeVisible();
    expect(await shopLog(page)).toBe('searched: boots');
    await page.getByRole('button', { name: 'Run it' }).click();
    await expect(page.getByTestId('site-tools-result')).toContainText('Cart emptied.');
    await expect.poll(() => shopLog(page)).toBe('cart emptied');

    // No prompt went to the chat.
    await expect(page.locator('[data-testid="message-container"]')).toHaveCount(0);

    // Revoking the site's access takes its tools off the bench.
    await page.getByTestId('web-pane-revoke').click();
    await expect(page.getByTestId('site-tools-open')).toHaveCount(0);
  });
});
