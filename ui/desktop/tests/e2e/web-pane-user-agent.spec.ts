import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test, expect } from './fixtures';

// What the web pane tells sites it is, in the running app. Some sites refuse a
// browser that names Electron (Target's sign-in answered 401 at the email step).

const seen: { header?: string; script?: string } = {};
let server: Server;
let origin: string;

test.beforeAll(async () => {
  server = createServer((request, response) => {
    if (request.url === '/page') {
      seen.header = request.headers['user-agent'];
      response.writeHead(200, { 'content-type': 'text/html' });
      response.end(`<!doctype html><title>Agent</title>
<script>fetch('/script', { method: 'POST', body: navigator.userAgent });</script>`);
      return;
    }
    if (request.url === '/script' && request.method === 'POST') {
      let body = '';
      request.on('data', (chunk) => (body += chunk));
      request.on('end', () => {
        seen.script = body;
        response.end();
      });
      return;
    }
    response.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

test.afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

test.describe("the web pane's user agent", () => {
  test.use({ gooseConfig: 'GOOSE_PROVIDER: ollama\nGOOSE_MODEL: e2e-unused\n' });

  test('names Skink and not Electron, to the server and to the page', async ({
    goosePage: page,
  }) => {
    await page.getByTestId('web-pane-open').click();
    const address = page.getByTestId('web-pane-address');
    await expect(address).toBeVisible();
    await address.fill(`${origin}/page`);
    await address.press('Enter');

    await expect.poll(() => seen.script).toBeTruthy();
    for (const userAgent of [seen.header, seen.script]) {
      expect(userAgent).toMatch(/ Skink\/\S+ Chrome\//);
      expect(userAgent).not.toMatch(/Electron/);
    }
  });
});
