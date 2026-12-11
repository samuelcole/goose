import { createConnection, createServer, Server } from 'net';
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

let holder: Server | null = null;

test.beforeAll(async () => {
  // If another run already holds the port, the condition under test holds anyway.
  holder = await new Promise<Server | null>((resolve, reject) => {
    const server = createServer((socket) => socket.destroy());
    server.once('error', (error: NodeJS.ErrnoException) =>
      error.code === 'EADDRINUSE' ? resolve(null) : reject(error)
    );
    server.listen(CONTESTED_PORT, '127.0.0.1', () => resolve(server));
  });
  expect(await listening(CONTESTED_PORT)).toBe(true);
});

test.afterAll(async () => {
  await new Promise((resolve) => (holder ? holder.close(resolve) : resolve(undefined)));
});

test('the app opens on its own profile while another app holds port 9222', async ({
  goosePage: page,
}) => {
  await expect(page.getByRole('heading', { name: 'Welcome to Skink' })).toBeVisible();
});
