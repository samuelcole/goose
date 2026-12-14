import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Page } from '@playwright/test';
import { test, expect } from './fixtures';

// How long the agent's open of a page waits for the page's tools, against real
// pages in the running app (distro/web-panes.md). Needs no model: the opens
// are made through the pane's own tool, from the window.

const PAGES: Record<string, string> = {
  '/plain': '<!doctype html><title>Plain</title><p>Nothing to offer.</p>',
  // Registers a tool from its load handler, a moment after the page loaded.
  '/late': `<!doctype html><title>Late</title><p>Tools soon.</p>
<script>
  addEventListener('load', () => setTimeout(() => {
    document.modelContext.registerTool({
      name: 'find_book',
      description: 'Finds a book.',
      execute: async () => 'found',
    });
  }, 50));
</script>`,
};

// Modules of the running app, as its Vite dev server serves them.
const WEB_PANE_MODULE = '/src/acp/webPane.ts';
const PAGES_REGISTRY_MODULE = '/src/acp/pagesRegistry.ts';
const PANE_CONTROL_MODULE = '/src/acp/paneControl.ts';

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

async function openPane(page: Page): Promise<string> {
  await page.getByTestId('web-pane-open').click();
  await expect(page.getByTestId('web-pane-address')).toBeVisible();
  const sessionId = await page.evaluate(async (path) => {
    const webPane = await import(/* @vite-ignore */ path);
    return (webPane.getOpenWebPaneIds() as string[])[0];
  }, WEB_PANE_MODULE);
  expect(sessionId).toBeTruthy();
  return sessionId;
}

// The agent's own open, timed from the window. It stands for an open in a
// turn the user started, which is what lets the agent drive the pane.
async function agentOpens(page: Page, sessionId: string, url: string) {
  return page.evaluate(
    async ({ sessionId, url, path, controlPath }) => {
      const registry = await import(/* @vite-ignore */ path);
      const paneControl = await import(/* @vite-ignore */ controlPath);
      paneControl.letAgentDrivePane(sessionId, 'turn');
      const started = performance.now();
      const result = await registry.handleCall(
        sessionId,
        `e2e-${Math.random()}`,
        'webpane_open',
        { url },
        `__pane__:${sessionId}`
      );
      return {
        ms: performance.now() - started,
        result: result as { text: string; isError?: boolean },
      };
    },
    { sessionId, url, path: PAGES_REGISTRY_MODULE, controlPath: PANE_CONTROL_MODULE }
  );
}

test.describe("an open's wait for a page's tools", () => {
  test.use({ gooseConfig: 'GOOSE_PROVIDER: ollama\nGOOSE_MODEL: e2e-unused\n' });

  test('a page reports its load for the document main announced', async ({ goosePage: page }) => {
    await openPane(page);
    await page.evaluate(() => {
      const seen: unknown[] = [];
      (window as unknown as { __settleEvents: unknown[] }).__settleEvents = seen;
      const bridge = (
        window as unknown as {
          electron: {
            webPane: { onEvent: (callback: (event: { type: string }) => void) => () => void };
          };
        }
      ).electron;
      bridge.webPane.onEvent((event) => {
        if (event.type === 'document' || event.type === 'loaded') seen.push(event);
      });
    });
    const address = page.getByTestId('web-pane-address');
    await address.fill(`${origin}/plain`);
    await address.press('Enter');

    await expect
      .poll(() =>
        page.evaluate(() =>
          (window as unknown as { __settleEvents: { type: string }[] }).__settleEvents.map(
            (event) => event.type
          )
        )
      )
      .toEqual(['document', 'loaded']);
    const [document, loaded] = await page.evaluate(
      () => (window as unknown as { __settleEvents: { documentId: string }[] }).__settleEvents
    );
    expect(loaded.documentId).toBe(document.documentId);
  });

  test("answers the agent's open of a page with no tools, and still tells it about tools registered just after load", async ({
    goosePage: page,
  }) => {
    const sessionId = await openPane(page);
    // The first open into a new pane also waits for the pane's own blank load.
    await agentOpens(page, sessionId, `${origin}/plain`);

    const plain = await agentOpens(page, sessionId, `${origin}/plain`);
    expect(plain.result.isError).toBeFalsy();
    expect(JSON.parse(plain.result.text)).toMatchObject({ title: 'Plain' });
    // Recorded, not asserted: a wall-clock cap flakes on a busy machine, and
    // webPane.test.ts pins the wait itself on a fake clock.
    test.info().annotations.push({ type: 'plain open ms', description: plain.ms.toFixed(0) });

    const late = await agentOpens(page, sessionId, `${origin}/late`);
    test.info().annotations.push({ type: 'late open ms', description: late.ms.toFixed(0) });
    expect(JSON.parse(late.result.text).note).toMatch(/offers its own tools/);
  });
});
