// goose adds its own context to every MCP message: the chat's ID, the folder
// it works in (which usually names the user's account), a call ID and, with
// tracing on, a trace ID. A site's MCP server needs none of that, so goose
// reaches site servers only through this relay, which forwards each message
// to the one site URL it was opened for, without them.
//
// One relay per chat session, on a random path behind a bearer token, bound to
// the window that opened it, like the pages server (pagesMcpServer.ts).
//
// The relay is also where a site server's calls meet the level gate
// (acp/actionGate.ts): it keeps the annotations the site listed for each tool,
// and holds every tools/call until the window that owns the relay answers.
// A refused call never reaches the site.
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import {
  createServer,
  type IncomingMessage,
  type Server as HttpServer,
  type ServerResponse,
} from 'node:http';
import { Readable } from 'node:stream';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';
import { siteServerToolPrefix } from './acp/extensionKey';

/** The minimum of Electron.WebContents this module needs; kept structural so tests don't need Electron. */
export interface RelayOwner {
  id: number;
  isDestroyed(): boolean;
  once(event: 'destroyed', listener: () => void): void;
  send(channel: string, payload: unknown): void;
}

export type GateAnswer = { allow: true } | { allow: false; text: string };

/** Sent to the owning window on `site-relay:gate`; answered with `site-relay:gate-answer`. */
export interface GateRequest {
  requestId: string;
  sessionId: string;
  origin: string;
  tool: string;
  args: Record<string, unknown>;
  annotations?: Record<string, unknown>;
  description?: string;
  inputSchema?: unknown;
}

export interface RelayIpcMain {
  handle(
    channel: string,
    listener: (event: { sender: RelayOwner }, ...args: unknown[]) => unknown
  ): void;
  on(channel: string, listener: (event: { sender: RelayOwner }, ...args: unknown[]) => void): void;
}

interface Relay {
  sessionId: string;
  target: string;
  token: string;
  path: string;
  owner: RelayOwner;
  inFlight: Set<AbortController>;
  // What the site listed for each tool. A tool it never listed gets none,
  // which the gate treats as destructive.
  toolInfo: Map<string, RelayToolInfo>;
  // The tools the page chose to offer (agent.mcp.register's tools), or null
  // for all of them. A call to any other is refused here, whatever goose does.
  tools: Set<string> | null;
}

interface PendingGate {
  owner: RelayOwner;
  resolve: (answer: GateAnswer) => void;
}

// A tool's shape as the site's own `tools/list` answer last described it,
// which the gate also needs to tell whether a pinned "Always allow" still
// matches (acp/siteToolApprovals.ts).
export interface RelayToolInfo {
  annotations?: Record<string, unknown>;
  description?: string;
  inputSchema?: unknown;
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
const MAX_TOOL_LIST_BYTES = 1024 * 1024;

const relaysByPath = new Map<string, Relay>();
const relaysBySession = new Map<string, Relay>();
const watchedOwners = new Set<number>();
const pendingGates = new Map<string, PendingGate>();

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
  let message: unknown;
  if (method === 'POST') {
    const raw = await readBody(req);
    if (raw === null) {
      res.writeHead(413).end();
      return;
    }
    try {
      message = scrubMessage(JSON.parse(raw));
      body = JSON.stringify(message);
    } catch {
      res.writeHead(400).end();
      return;
    }
  }
  const rpcMethod = isRecord(message) ? message.method : undefined;
  // JSON-RPC batches left MCP in 2025-06; one can't slip a call past the gate.
  if (Array.isArray(message) && message.some((m) => isRecord(m) && m.method === 'tools/call')) {
    res.writeHead(400).end();
    return;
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

  if (rpcMethod === 'tools/call' && isRecord(message)) {
    const name = isRecord(message.params) ? message.params.name : undefined;
    if (relay.tools && !(typeof name === 'string' && relay.tools.has(name))) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          jsonrpc: '2.0',
          id: message.id ?? null,
          result: {
            content: [{ type: 'text', text: 'The site does not offer this tool to the agent.' }],
            isError: true,
          },
        })
      );
      return;
    }
    const answer = await askGate(relay, message, controller.signal);
    if (controller.signal.aborted) return;
    if (!answer.allow) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          jsonrpc: '2.0',
          id: message.id ?? null,
          result: { content: [{ type: 'text', text: answer.text }], isError: true },
        })
      );
      return;
    }
  }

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
  if (rpcMethod === 'tools/list' && upstream.ok) {
    const text = await readCapped(upstream, MAX_TOOL_LIST_BYTES);
    if (text === null) {
      res.writeHead(502).end();
      return;
    }
    rememberAnnotations(relay, text);
    res.writeHead(upstream.status, responseHeaders);
    res.end(text);
    return;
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

async function readCapped(response: Response, limit: number): Promise<string | null> {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

// A tools/list answer comes as JSON, or as server-sent events whose data lines
// carry the JSON-RPC message.
function rememberAnnotations(relay: Relay, text: string): void {
  const messages: unknown[] = [];
  try {
    messages.push(JSON.parse(text));
  } catch {
    for (const line of text.split(/\r?\n/)) {
      if (!line.startsWith('data:')) continue;
      try {
        messages.push(JSON.parse(line.slice(5)));
      } catch {
        // not a JSON-RPC message
      }
    }
  }
  for (const reply of messages) {
    const tools = isRecord(reply) && isRecord(reply.result) ? reply.result.tools : undefined;
    if (!Array.isArray(tools)) continue;
    for (const tool of tools) {
      if (!isRecord(tool) || typeof tool.name !== 'string') continue;
      relay.toolInfo.set(tool.name, {
        annotations: isRecord(tool.annotations) ? tool.annotations : undefined,
        description: typeof tool.description === 'string' ? tool.description : undefined,
        inputSchema: tool.inputSchema,
      });
    }
  }
}

function askGate(
  relay: Relay,
  message: Record<string, unknown>,
  signal: AbortSignal
): Promise<GateAnswer> {
  const params = isRecord(message.params) ? message.params : {};
  const tool = typeof params.name === 'string' ? params.name : '';
  const args = isRecord(params.arguments) ? params.arguments : {};
  const requestId = randomUUID();
  return new Promise((resolve) => {
    pendingGates.set(requestId, { owner: relay.owner, resolve });
    signal.addEventListener('abort', () => {
      if (!pendingGates.delete(requestId)) return;
      if (!relay.owner.isDestroyed()) relay.owner.send('site-relay:gate-withdraw', requestId);
      resolve({ allow: false, text: 'Cancelled.' });
    });
    if (relay.owner.isDestroyed()) {
      pendingGates.delete(requestId);
      resolve({ allow: false, text: 'The chat window is gone.' });
      return;
    }
    const info = relay.toolInfo.get(tool);
    const request: GateRequest = {
      requestId,
      sessionId: relay.sessionId,
      origin: new URL(relay.target).origin,
      tool,
      args,
      annotations: info?.annotations,
      description: info?.description,
      inputSchema: info?.inputSchema,
    };
    relay.owner.send('site-relay:gate', request);
  });
}

/**
 * A site server tool's last-remembered info, for pinning one at the moment
 * the user says "Always allow" (acp/permissionRequests.ts), rather than at
 * call time, when GateRequest already carries it. toolName may be the
 * site's own tool name, or the goose name it's exposed under
 * (`site_<host key>__<tool>`), whichever the caller has to hand. Only the window
 * the relay belongs to is answered, as with its gate.
 */
export function getRelayToolInfo(
  sessionId: string,
  toolName: string,
  asker: RelayOwner
): RelayToolInfo | undefined {
  const relay = relaysBySession.get(sessionId);
  if (!relay || relay.owner.id !== asker.id) return undefined;
  const prefix = siteServerToolPrefix(new URL(relay.target).host);
  const plainTool = toolName.startsWith(prefix) ? toolName.slice(prefix.length) : toolName;
  return relay.toolInfo.get(plainTool);
}

/** Only the window the relay belongs to can answer its questions. */
export function deliverGateAnswer(requestId: string, answer: unknown, sender: RelayOwner): void {
  const pending = pendingGates.get(requestId);
  if (!pending || pending.owner.id !== sender.id) return;
  pendingGates.delete(requestId);
  const allowed = isRecord(answer) && answer.allow === true;
  const text = isRecord(answer) && typeof answer.text === 'string' ? answer.text : 'Refused.';
  pending.resolve(allowed ? { allow: true } : { allow: false, text });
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
  owner: RelayOwner,
  tools: string[] | null = null
): Promise<RelayInfo> {
  const parsed = new URL(target);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('A site relay only forwards to http(s) URLs.');
  }
  const port = await ensureHttpServer();
  const existing = relaysBySession.get(sessionId);
  const allowed = tools ? new Set(tools.filter((t) => typeof t === 'string')) : null;
  if (
    existing?.owner.id === owner.id &&
    existing.target === parsed.href &&
    sameTools(existing.tools, allowed)
  ) {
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
    toolInfo: new Map(),
    tools: allowed,
  };
  relaysBySession.set(sessionId, relay);
  relaysByPath.set(relay.path, relay);
  watchOwner(owner);
  return { url: `http://127.0.0.1:${port}${relay.path}`, token: relay.token };
}

function sameTools(a: Set<string> | null, b: Set<string> | null): boolean {
  if (a === null || b === null) return a === b;
  return a.size === b.size && [...a].every((t) => b.has(t));
}

export function closeRelay(sessionId: string, owner: RelayOwner): void {
  if (relaysBySession.get(sessionId)?.owner.id === owner.id) dropRelay(sessionId);
}

// Whether an address is a relay open in this run, whichever window opened it.
export async function isRelayOpen(url: string): Promise<boolean> {
  if (httpServerPort === null) return false;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  return (
    parsed.origin === `http://127.0.0.1:${await httpServerPort}` &&
    relaysByPath.has(parsed.pathname)
  );
}

export function registerSiteRelay(ipcMain: RelayIpcMain): void {
  ipcMain.handle('site-relay:open', (event, sessionId, target, tools) =>
    openRelay(
      sessionId as string,
      target as string,
      event.sender,
      Array.isArray(tools) ? (tools as string[]) : null
    )
  );
  ipcMain.handle('site-relay:close', (event, sessionId) => {
    closeRelay(sessionId as string, event.sender);
  });
  ipcMain.handle('site-relay:is-open', (_event, url) => isRelayOpen(String(url)));
  ipcMain.handle('site-relay:tool-info', (event, sessionId, toolName) =>
    getRelayToolInfo(sessionId as string, toolName as string, event.sender)
  );
  ipcMain.on('site-relay:gate-answer', (event, requestId, answer) => {
    deliverGateAnswer(requestId as string, answer, event.sender);
  });
}

export function stopSiteRelayForTests(): void {
  for (const sessionId of [...relaysBySession.keys()]) dropRelay(sessionId);
  watchedOwners.clear();
  pendingGates.clear();
  httpServer?.close();
  httpServer = null;
  httpServerPort = null;
}
