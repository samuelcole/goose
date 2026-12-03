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
import { randomBytes, randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server as HttpServer } from 'node:http';
import { Server as McpServer } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';

let callTimeoutMs = 60_000;

/** Only for tests: the real timeout is 60s, far too slow to exercise directly. */
export function setCallTimeoutMsForTests(ms: number): void {
  callTimeoutMs = ms;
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
  on(
    channel: string,
    listener: (event: { sender: PagesOwner }, ...args: unknown[]) => void
  ): void;
}

export interface PagesCallResult {
  text: string;
  isError?: boolean;
  structuredContent?: Record<string, unknown>;
}

const pagesToolSchema = z.object({
  name: z.string().min(1).max(128),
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
  mcp: McpServer;
  transports: Map<string, StreamableHTTPServerTransport>;
  pendingCalls: Map<string, (result: PagesCallResult) => void>;
}

const bindingsByPath = new Map<string, Binding>();
const bindingsBySession = new Map<string, Binding>();
const watchedOwners = new Set<number>();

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
  if (req.headers.authorization !== `Bearer ${binding.token}`) {
    res.writeHead(401).end();
    return;
  }
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : undefined;
  const mcpSessionId = req.headers['mcp-session-id'];
  let transport = typeof mcpSessionId === 'string' ? binding.transports.get(mcpSessionId) : undefined;
  if (!transport) {
    const created: StreamableHTTPServerTransport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      onsessioninitialized: (id) => {
        binding.transports.set(id, created);
      },
    });
    created.onclose = () => {
      for (const [id, t] of binding.transports) {
        if (t === created) binding.transports.delete(id);
      }
    };
    await binding.mcp.connect(created);
    transport = created;
  }
  await transport.handleRequest(req, res, body);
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
    timer = setTimeout(() => {
      finish({ text: `${name} timed out`, isError: true });
      sendCancel();
    }, callTimeoutMs);
    signal?.addEventListener('abort', () => {
      finish({ text: `${name} was cancelled`, isError: true });
      sendCancel();
    });

    if (binding.owner.isDestroyed()) {
      finish({ text: 'The chat window is gone.', isError: true });
      return;
    }
    binding.owner.send('pages:call', { sessionId: binding.sessionId, callId, name, args });
  });
}

function buildMcpServer(binding: Binding): McpServer {
  const server = new McpServer(
    { name: 'pages', version: '0.0.1' },
    { capabilities: { tools: { listChanged: true } } }
  );
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: binding.tools.map((tool) => ({
      name: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema ?? { type: 'object', properties: {} },
      ...(tool.annotations ? { annotations: tool.annotations } : {}),
    })),
  }));
  server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
    const { name, arguments: args = {} } = request.params;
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

export async function attachSession(sessionId: string, owner: PagesOwner): Promise<PagesBindingInfo> {
  dropBinding(sessionId);
  const port = await ensureHttpServer();
  const path = `/pages/${randomUUID()}/mcp`;
  const token = randomBytes(24).toString('hex');
  const binding: Binding = {
    sessionId,
    token,
    path,
    owner,
    tools: [],
    mcp: undefined as unknown as McpServer,
    transports: new Map(),
    pendingCalls: new Map(),
  };
  binding.mcp = buildMcpServer(binding);
  bindingsBySession.set(sessionId, binding);
  bindingsByPath.set(path, binding);
  watchOwner(owner);
  return { url: `http://127.0.0.1:${port}${path}`, token };
}

export function detachSession(sessionId: string): void {
  dropBinding(sessionId);
}

export function setSessionTools(sessionId: string, tools: unknown): void {
  const binding = bindingsBySession.get(sessionId);
  if (!binding) return;
  binding.tools = pagesToolsSchema.catch([]).parse(tools);
  void binding.mcp.sendToolListChanged().catch(() => {});
}

export function deliverCallResult(sessionId: string, callId: string, result: unknown, sender: PagesOwner): void {
  const binding = bindingsBySession.get(sessionId);
  if (!binding || binding.owner !== sender) return;
  const parsed = pagesCallResultSchema.safeParse(result);
  if (!parsed.success) return;
  binding.pendingCalls.get(callId)?.(parsed.data);
}

export function registerPagesMcpServer(ipcMain: IpcMainLike): void {
  ipcMain.handle('pages:attach', (event, sessionId) => attachSession(sessionId as string, event.sender));
  ipcMain.handle('pages:detach', (_event, sessionId) => {
    detachSession(sessionId as string);
  });
  ipcMain.handle('pages:set-tools', (_event, sessionId, tools) => {
    setSessionTools(sessionId as string, tools);
  });
  ipcMain.on('pages:call-result', (event, sessionId, callId, result) => {
    deliverCallResult(sessionId as string, callId as string, result, event.sender);
  });
}

export function stopPagesMcpServerForTests(): void {
  for (const sessionId of [...bindingsBySession.keys()]) dropBinding(sessionId);
  watchedOwners.clear();
  callTimeoutMs = 60_000;
  httpServer?.close();
  httpServer = null;
  httpServerPort = null;
}
