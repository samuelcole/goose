// The "pages" MCP server: a standard streamable-HTTP MCP server the app hosts
// itself on 127.0.0.1, so Skink's web pane and page tools reach stock goose
// through `_goose/unstable/session/extensions/add` instead of custom ACP
// methods. One binding per chat session, each with its own random path and
// bearer token bound to the renderer (webContents) that attached it, so a
// session's tools are never reachable with another session's token.
//
// This module only knows how to list whatever tools the renderer last pushed
// and forward a call to that renderer; it has no opinion about what the
// tools do. The renderer-side registry (acp/pagesRegistry.ts) is the source
// of truth for the tool list and runs the calls.
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server as HttpServer } from 'node:http';
import { Server as McpServer } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import {
  DISCLOSURE_REFUSAL_MESSAGE,
  disclosesRecalledMemory,
  pageBoundArguments,
  openedAddressToCheck,
} from './skink/memory/disclosureGuard';
import { recalledTexts, typedTexts } from './skink/memory/recalledLedger';

// A backstop: the renderer times out a call once it runs, but a call can first
// wait on the user's OK (acp/actionGate.ts), as long as goose waits for it.
const DEFAULT_CALL_TIMEOUT_MS = 300_000;
// Opening a page can wait on the user's answer to the site prompt.
const DEFAULT_OPEN_TIMEOUT_MS = 120_000;
let callTimeoutMs = DEFAULT_CALL_TIMEOUT_MS;
let openTimeoutMs = DEFAULT_OPEN_TIMEOUT_MS;

/** Only for tests: the real timeouts are far too slow to exercise directly. */
export function setCallTimeoutMsForTests(ms: number, openMs = ms): void {
  callTimeoutMs = ms;
  openTimeoutMs = openMs;
}

/** The minimum of Electron.WebContents this module needs; kept structural so tests don't need Electron. */
export interface PagesOwner {
  id: number;
  isDestroyed(): boolean;
  send(channel: string, ...args: unknown[]): void;
  once(event: 'destroyed', listener: () => void): void;
  on(
    event: 'did-start-navigation',
    listener: (event: unknown, url: string, isSameDocument: boolean, isMainFrame: boolean) => void
  ): void;
}

export interface IpcMainLike {
  handle(
    channel: string,
    listener: (event: { sender: PagesOwner }, ...args: unknown[]) => unknown
  ): void;
  on(channel: string, listener: (event: { sender: PagesOwner }, ...args: unknown[]) => void): void;
}

export interface PagesCallResult {
  text: string;
  isError?: boolean;
  structuredContent?: Record<string, unknown>;
}

const pagesToolSchema = z.object({
  name: z.string().min(1).max(128),
  binding: z.string().min(1).max(256),
  description: z.string().min(1),
  inputSchema: z.record(z.string(), z.unknown()).optional(),
  annotations: z.record(z.string(), z.unknown()).optional(),
});
export type PagesTool = z.infer<typeof pagesToolSchema>;
const pagesToolsSchema = z.array(pagesToolSchema);

const pagesCallResultSchema = z.object({
  text: z.string(),
  isError: z.boolean().optional(),
  structuredContent: z.record(z.string(), z.unknown()).optional(),
});

interface Binding {
  sessionId: string;
  token: string;
  path: string;
  owner: PagesOwner;
  tools: PagesTool[];
  // What goose was last shown: exposed name -> the document behind it. A call
  // is pinned to that document, so a page replaced since can't receive it.
  listed: Map<string, string>;
  servers: Set<McpServer>;
  // Servers whose client hasn't listed tools since they last changed. The SDK
  // drops a list_changed sent while the client's GET stream is closed, so it's
  // sent again when that stream opens.
  unlisted: Set<McpServer>;
  transports: Map<string, StreamableHTTPServerTransport>;
  pendingCalls: Map<string, (result: PagesCallResult) => void>;
}

const bindingsByPath = new Map<string, Binding>();
const bindingsBySession = new Map<string, Binding>();
const watchedOwners = new Set<number>();
const serverByTransport = new WeakMap<StreamableHTTPServerTransport, McpServer>();

const MAX_BODY_BYTES = 8 * 1024 * 1024;

let httpServer: HttpServer | null = null;
let httpServerPort: Promise<number> | null = null;

function ensureHttpServer(): Promise<number> {
  if (httpServerPort) return httpServerPort;
  httpServerPort = new Promise((resolve, reject) => {
    const server = createServer((req, res) => {
      void handleHttpRequest(req, res).catch(() => {
        if (!res.headersSent) res.writeHead(500);
        res.end();
      });
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        reject(new Error('Failed to bind the pages MCP server.'));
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

async function handleHttpRequest(
  req: IncomingMessage,
  res: import('node:http').ServerResponse
): Promise<void> {
  const path = (req.url ?? '').split('?')[0];
  const binding = bindingsByPath.get(path);
  if (!binding) {
    res.writeHead(404).end();
    return;
  }
  // goose never sends an Origin, and always addresses the loopback IP: a
  // request with an Origin, or for another Host (DNS rebinding), came from a
  // web page and is refused before anything else.
  if (
    req.headers.origin !== undefined ||
    req.headers.host !== `127.0.0.1:${req.socket.localPort}`
  ) {
    res.writeHead(403).end();
    return;
  }
  if (!tokenMatches(req.headers.authorization, binding.token)) {
    res.writeHead(401).end();
    return;
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY_BYTES) {
      res.writeHead(413, { connection: 'close' }).end();
      req.destroy();
      return;
    }
    chunks.push(chunk as Buffer);
  }
  const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : undefined;
  const mcpSessionId = req.headers['mcp-session-id'];
  let transport =
    typeof mcpSessionId === 'string' ? binding.transports.get(mcpSessionId) : undefined;
  if (transport && req.method === 'GET') {
    resendWhenStreamOpens(binding, serverByTransport.get(transport), res);
  }
  if (!transport) {
    // One MCP server per transport: an SDK server holds a single transport.
    const server = buildMcpServer(binding);
    const created: StreamableHTTPServerTransport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      onsessioninitialized: (id) => {
        binding.transports.set(id, created);
      },
    });
    created.onclose = () => {
      binding.servers.delete(server);
      binding.unlisted.delete(server);
      for (const [id, t] of binding.transports) {
        if (t === created) binding.transports.delete(id);
      }
    };
    binding.servers.add(server);
    serverByTransport.set(created, server);
    await server.connect(created);
    transport = created;
  }
  await transport.handleRequest(req, res, body);
}

// The transport registers the GET stream before the response's headers are
// written, so a notification sent then is the stream's first event.
function resendWhenStreamOpens(
  binding: Binding,
  server: McpServer | undefined,
  res: import('node:http').ServerResponse
): void {
  if (!server) return;
  const writeHead = res.writeHead;
  res.writeHead = function (this: typeof res, ...args: Parameters<typeof writeHead>) {
    res.writeHead = writeHead;
    const result = writeHead.apply(this, args);
    if (res.statusCode === 200 && binding.unlisted.has(server)) {
      void server.sendToolListChanged().catch(() => {});
    }
    return result;
  } as typeof writeHead;
}

function toMcpResult(result: PagesCallResult) {
  return {
    content: [{ type: 'text' as const, text: result.text }],
    isError: result.isError ?? false,
    ...(result.structuredContent ? { structuredContent: result.structuredContent } : {}),
  };
}

function forwardCall(
  binding: Binding,
  name: string,
  args: Record<string, unknown>,
  signal: AbortSignal | undefined
): Promise<ReturnType<typeof toMcpResult>> {
  const pinned = binding.listed.get(name);
  if (!pinned) {
    return Promise.resolve(
      toMcpResult({
        text: `${name} isn't among the tools currently offered. Check the current tools and try again.`,
        isError: true,
      })
    );
  }
  return new Promise((resolve) => {
    const callId = randomUUID();
    let timer: ReturnType<typeof setTimeout> | undefined;

    const finish = (result: PagesCallResult) => {
      if (!binding.pendingCalls.delete(callId)) return;
      if (timer) clearTimeout(timer);
      resolve(toMcpResult(result));
    };
    const sendCancel = () => {
      if (!binding.owner.isDestroyed()) {
        binding.owner.send('pages:cancel', { sessionId: binding.sessionId, callId });
      }
    };

    binding.pendingCalls.set(callId, finish);
    timer = setTimeout(
      () => {
        finish({ text: `${name} timed out`, isError: true });
        sendCancel();
      },
      name === 'webpane_open' ? openTimeoutMs : callTimeoutMs
    );
    signal?.addEventListener('abort', () => {
      finish({ text: `${name} was cancelled`, isError: true });
      sendCancel();
    });

    if (binding.owner.isDestroyed()) {
      finish({ text: 'The chat window is gone.', isError: true });
      return;
    }
    binding.owner.send('pages:call', {
      sessionId: binding.sessionId,
      callId,
      name,
      args,
      binding: pinned,
    });
  });
}

// goose puts these in the system prompt. Without them the agent fetches and
// tells the user what it found, and the user would rather see it. Tools are
// named as goose prefixes them: a model told the bare name calls it, and fails.
export const PAGES_INSTRUCTIONS = `The web pane beside the chat is how you show the user the web. Show, don't tell: for any web task, open the page that has the answer or the thing they want, and let them see it there, even when you already know the answer.

- A forecast: a weather site's forecast for their location, such as Weather Underground. Use a place the user named in this chat; if they haven't, ask, or open a page that finds their location itself. An address built from what you remember about them is refused; going back to an exact address from your memories is fine. Opening hours: the place's own hours page. A fact: its Wikipedia article or the source that states it. Reviews, shopping, a recipe, booking: the page itself.
- Find that page however you like; the user doesn't see how. Go straight to an address only when it's a site's home page or one you're sure exists. Don't build a deeper address from what you remember of a site: those are usually wrong. Find the page instead. If you can run shell commands, uvx ddgs text -q "<query>" -m 5 lists likely pages cheaply. Otherwise open a search engine's results page in the pane, such as https://www.google.com/search?q=<query>, and follow the best result.
- Leave a search results page up as the answer only when the results are what the user wants to see.
- Open pages with pages__webpane_open, rather than fetching them with a shell command or another tool. Read them with pages__webpane_read or pages__webpane_snapshot, then guide, point or act as far as the site allows, and answer in a sentence or two.
- If a page is already open and the task is about it, start from it.
- End every turn where you answered from a page with the answer in view: point at the passage it came from with pages__webpane_point, giving text, a short exact quote from what you read. It scrolls there and highlights it. When you open a page for a known passage, pass it as show to pages__webpane_open instead. Pointing works on any page and changes nothing there. Don't reopen a page with a #:~:text= address to scroll it.
- When the user asks where something is on the page, point at it with pages__webpane_point, giving text or, for a button, link or field, a ref from pages__webpane_snapshot, and name it in plain words. Refs like e7 are for the page tools only: never tell the user a ref.`;

function buildMcpServer(binding: Binding): McpServer {
  const server = new McpServer(
    { name: 'pages', version: '0.0.1' },
    { capabilities: { tools: { listChanged: true } }, instructions: PAGES_INSTRUCTIONS }
  );
  // A page's annotations are its own claim, and goose's Smart approve runs a
  // tool marked readOnlyHint without asking, so they never reach goose.
  server.setRequestHandler(ListToolsRequestSchema, async () => {
    binding.listed = new Map(binding.tools.map((tool) => [tool.name, tool.binding]));
    binding.unlisted.delete(server);
    return {
      tools: binding.tools.map((tool) => ({
        name: tool.name,
        description: tool.description,
        inputSchema: tool.inputSchema ?? { type: 'object', properties: {} },
      })),
    };
  });
  server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
    const { name, arguments: args = {} } = request.params;
    // "Recall never goes to a page" (distro/web-panes.md): refused before the
    // renderer is asked to run it, and nothing is recorded as received, since
    // the page never got it. The refusal never echoes the memory text.
    const recalled = recalledTexts(binding.sessionId);
    const bound =
      name === 'webpane_open' && typeof args.url === 'string'
        ? openedAddressToCheck(args.url, recalled)
        : pageBoundArguments(name, args as Record<string, unknown>);
    if (disclosesRecalledMemory(bound, recalled, typedTexts(binding.sessionId))) {
      return toMcpResult({ text: DISCLOSURE_REFUSAL_MESSAGE, isError: true });
    }
    return forwardCall(binding, name, args as Record<string, unknown>, extra.signal);
  });
  return server;
}

function dropBinding(sessionId: string): void {
  const binding = bindingsBySession.get(sessionId);
  if (!binding) return;
  bindingsBySession.delete(sessionId);
  bindingsByPath.delete(binding.path);
  for (const transport of binding.transports.values()) {
    void transport.close();
  }
  binding.servers.clear();
  binding.unlisted.clear();
  for (const finish of binding.pendingCalls.values()) {
    finish({ text: 'The chat window closed before this call finished.', isError: true });
  }
}

function dropBindingsForOwner(ownerId: number): void {
  for (const sessionId of [...bindingsBySession.keys()]) {
    if (bindingsBySession.get(sessionId)?.owner.id === ownerId) dropBinding(sessionId);
  }
}

function watchOwner(owner: PagesOwner): void {
  if (watchedOwners.has(owner.id)) return;
  watchedOwners.add(owner.id);
  owner.once('destroyed', () => dropBindingsForOwner(owner.id));
  owner.on('did-start-navigation', (_event, _url, isSameDocument, isMainFrame) => {
    if (isMainFrame && !isSameDocument) dropBindingsForOwner(owner.id);
  });
}

export interface PagesBindingInfo {
  url: string;
  token: string;
}

export async function attachSession(
  sessionId: string,
  owner: PagesOwner
): Promise<PagesBindingInfo> {
  const port = await ensureHttpServer();
  // Attaching is repeated (a chat shown again, ACP recovery, React's double
  // effects in development); rotating here would break a connect in flight.
  const existing = bindingsBySession.get(sessionId);
  if (existing?.owner === owner) {
    return { url: `http://127.0.0.1:${port}${existing.path}`, token: existing.token };
  }
  dropBinding(sessionId);
  const path = `/pages/${randomUUID()}/mcp`;
  const token = randomBytes(24).toString('hex');
  const binding: Binding = {
    sessionId,
    token,
    path,
    owner,
    tools: [],
    listed: new Map(),
    servers: new Set(),
    unlisted: new Set(),
    transports: new Map(),
    pendingCalls: new Map(),
  };
  bindingsBySession.set(sessionId, binding);
  bindingsByPath.set(path, binding);
  watchOwner(owner);
  return { url: `http://127.0.0.1:${port}${path}`, token };
}

function ownedBinding(sessionId: string, sender: PagesOwner): Binding | undefined {
  const binding = bindingsBySession.get(sessionId);
  return binding && binding.owner === sender ? binding : undefined;
}

export function setSessionTools(sessionId: string, tools: unknown, sender: PagesOwner): void {
  const binding = ownedBinding(sessionId, sender);
  if (!binding) return;
  binding.tools = pagesToolsSchema.catch([]).parse(tools);
  for (const server of binding.servers) {
    binding.unlisted.add(server);
    void server.sendToolListChanged().catch(() => {});
  }
}

export function deliverCallResult(
  sessionId: string,
  callId: string,
  result: unknown,
  sender: PagesOwner
): void {
  const binding = ownedBinding(sessionId, sender);
  if (!binding) return;
  const parsed = pagesCallResultSchema.safeParse(result);
  if (!parsed.success) return;
  binding.pendingCalls.get(callId)?.(parsed.data);
}

export function registerPagesMcpServer(ipcMain: IpcMainLike): void {
  ipcMain.handle('pages:attach', (event, sessionId) =>
    attachSession(sessionId as string, event.sender)
  );
  ipcMain.handle('pages:set-tools', (event, sessionId, tools) => {
    setSessionTools(sessionId as string, tools, event.sender);
  });
  ipcMain.on('pages:call-result', (event, sessionId, callId, result) => {
    deliverCallResult(sessionId as string, callId as string, result, event.sender);
  });
}

export function stopPagesMcpServerForTests(): void {
  for (const sessionId of [...bindingsBySession.keys()]) dropBinding(sessionId);
  watchedOwners.clear();
  callTimeoutMs = DEFAULT_CALL_TIMEOUT_MS;
  openTimeoutMs = DEFAULT_OPEN_TIMEOUT_MS;
  httpServer?.close();
  httpServer = null;
  httpServerPort = null;
}
