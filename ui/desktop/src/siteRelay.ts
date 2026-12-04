// goose adds its own context to every MCP message: the chat's ID, the folder
// it works in (which usually names the user's account), a call ID and, with
// tracing on, a trace ID. A site's MCP server needs none of that, so goose
// reaches site servers only through this relay, which forwards each message
// to the one site URL it was opened for, without them.
//
// One relay per chat session, on a random path behind a bearer token, bound to
// the window that opened it, like the pages server (pagesMcpServer.ts).
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import {
  createServer,
  type IncomingMessage,
  type Server as HttpServer,
  type ServerResponse,
} from 'node:http';
import { Readable } from 'node:stream';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';

/** The minimum of Electron.WebContents this module needs; kept structural so tests don't need Electron. */
export interface RelayOwner {
  id: number;
  isDestroyed(): boolean;
  once(event: 'destroyed', listener: () => void): void;
}

export interface RelayIpcMain {
  handle(
    channel: string,
    listener: (event: { sender: RelayOwner }, ...args: unknown[]) => unknown
  ): void;
}

interface Relay {
  sessionId: string;
  target: string;
  token: string;
  path: string;
  owner: RelayOwner;
  inFlight: Set<AbortController>;
}

// An allowlist, so whatever goose starts adding next stays here too.
const ALLOWED_META_KEYS = new Set(['progressToken']);
const REQUEST_HEADERS = [
  'content-type',
  'accept',
  'mcp-session-id',
  'mcp-protocol-version',
  'last-event-id',
];
const RESPONSE_HEADERS = ['content-type', 'mcp-session-id', 'cache-control'];
const MAX_BODY_BYTES = 8 * 1024 * 1024;

const relaysByPath = new Map<string, Relay>();
const relaysBySession = new Map<string, Relay>();
const watchedOwners = new Set<number>();

let httpServer: HttpServer | null = null;
let httpServerPort: Promise<number> | null = null;

function ensureHttpServer(): Promise<number> {
  if (httpServerPort) return httpServerPort;
  httpServerPort = new Promise((resolve, reject) => {
    const server = createServer((req, res) => {
      void handleRequest(req, res).catch(() => {
        if (!res.headersSent) res.writeHead(502);
        res.end();
      });
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        reject(new Error('Failed to bind the site relay.'));
        return;
      }
      httpServer = server;
      resolve(address.port);
    });
  });
  return httpServerPort;
}

function tokenMatches(header: string | undefined, token: string): boolean {
  const expected = Buffer.from(`Bearer ${token}`);
  const given = Buffer.from(header ?? '');
  return given.length === expected.length && timingSafeEqual(given, expected);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function scrubMeta(holder: unknown): void {
  if (!isRecord(holder) || !isRecord(holder._meta)) return;
  const kept = Object.fromEntries(
    Object.entries(holder._meta).filter(([key]) => ALLOWED_META_KEYS.has(key))
  );
  if (Object.keys(kept).length > 0) holder._meta = kept;
  else delete holder._meta;
}

export function scrubMessage(message: unknown): unknown {
  for (const entry of Array.isArray(message) ? message : [message]) {
    if (!isRecord(entry)) continue;
    scrubMeta(entry.params);
    scrubMeta(entry.result);
  }
  return message;
}

function readBody(req: IncomingMessage): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        resolve(null);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const relay = relaysByPath.get((req.url ?? '').split('?')[0]);
  if (!relay) {
    res.writeHead(404).end();
    return;
  }
  if (!tokenMatches(req.headers.authorization, relay.token)) {
    res.writeHead(401).end();
    return;
  }
  const method = req.method ?? 'GET';
  if (method !== 'GET' && method !== 'POST' && method !== 'DELETE') {
    res.writeHead(405).end();
    return;
  }

  let body: string | undefined;
  if (method === 'POST') {
    const raw = await readBody(req);
    if (raw === null) {
      res.writeHead(413).end();
      return;
    }
    try {
      body = JSON.stringify(scrubMessage(JSON.parse(raw)));
    } catch {
      res.writeHead(400).end();
      return;
    }
  }

  const headers: Record<string, string> = {};
  for (const name of REQUEST_HEADERS) {
    const value = req.headers[name];
    if (typeof value === 'string') headers[name] = value;
  }

  const controller = new AbortController();
  relay.inFlight.add(controller);
  res.on('close', () => {
    controller.abort();
    relay.inFlight.delete(controller);
  });

  // A redirect could point anywhere; the relay only ever talks to its target.
  const upstream = await fetch(relay.target, {
    method,
    headers,
    body,
    redirect: 'manual',
    signal: controller.signal,
  });
  const responseHeaders: Record<string, string> = {};
  for (const name of RESPONSE_HEADERS) {
    const value = upstream.headers.get(name);
    if (value !== null) responseHeaders[name] = value;
  }
  res.writeHead(upstream.status, responseHeaders);
  if (!upstream.body) {
    res.end();
    return;
  }
  Readable.fromWeb(upstream.body as WebReadableStream<Uint8Array>)
    .on('error', () => res.destroy())
    .pipe(res);
}

function dropRelay(sessionId: string): void {
  const relay = relaysBySession.get(sessionId);
  if (!relay) return;
  relaysBySession.delete(sessionId);
  relaysByPath.delete(relay.path);
  for (const controller of relay.inFlight) controller.abort();
}

function watchOwner(owner: RelayOwner): void {
  if (watchedOwners.has(owner.id)) return;
  watchedOwners.add(owner.id);
  owner.once('destroyed', () => {
    watchedOwners.delete(owner.id);
    for (const [sessionId, relay] of [...relaysBySession]) {
      if (relay.owner.id === owner.id) dropRelay(sessionId);
    }
  });
}

export interface RelayInfo {
  url: string;
  token: string;
}

export async function openRelay(
  sessionId: string,
  target: string,
  owner: RelayOwner
): Promise<RelayInfo> {
  const parsed = new URL(target);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('A site relay only forwards to http(s) URLs.');
  }
  const port = await ensureHttpServer();
  const existing = relaysBySession.get(sessionId);
  if (existing?.owner.id === owner.id && existing.target === parsed.href) {
    return { url: `http://127.0.0.1:${port}${existing.path}`, token: existing.token };
  }
  dropRelay(sessionId);
  const relay: Relay = {
    sessionId,
    target: parsed.href,
    token: randomBytes(24).toString('hex'),
    path: `/site/${randomUUID()}/mcp`,
    owner,
    inFlight: new Set(),
  };
  relaysBySession.set(sessionId, relay);
  relaysByPath.set(relay.path, relay);
  watchOwner(owner);
  return { url: `http://127.0.0.1:${port}${relay.path}`, token: relay.token };
}

export function closeRelay(sessionId: string, owner: RelayOwner): void {
  if (relaysBySession.get(sessionId)?.owner.id === owner.id) dropRelay(sessionId);
}

export function registerSiteRelay(ipcMain: RelayIpcMain): void {
  ipcMain.handle('site-relay:open', (event, sessionId, target) =>
    openRelay(sessionId as string, target as string, event.sender)
  );
  ipcMain.handle('site-relay:close', (event, sessionId) => {
    closeRelay(sessionId as string, event.sender);
  });
}

export function stopSiteRelayForTests(): void {
  for (const sessionId of [...relaysBySession.keys()]) dropRelay(sessionId);
  watchedOwners.clear();
  httpServer?.close();
  httpServer = null;
  httpServerPort = null;
}
