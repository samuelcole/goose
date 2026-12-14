// Main process host for Skink's memory server, per distro/memory/CONTRACT.md.
// One stdio MCP client per app, spawned only when the backend is 'milamem'.
// The agent never reaches this module: it's wired to window.electron.memory
// (see types.ts) and only ever receives a session ID and plain text from the
// renderer. Provenance is built here, from this process's own clock, never
// from anything the renderer sends.
import fs from 'node:fs';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import {
  CreateMessageRequestSchema,
  ErrorCode,
  McpError,
  type CallToolRequest,
  type CreateMessageResult,
} from '@modelcontextprotocol/sdk/types.js';
import type { MemoryRuntime } from './memoryRuntime';
import { noteRecalled, recalledTexts } from './recalledLedger';
import {
  DEFAULT_MEMORY_BACKEND,
  DEFAULT_MEMORY_MODE,
  RECALL_QUERY_MAX_CHARS,
  RETAIN_MAX_CHARS,
  AGENT_RECALL_LIMITS,
  TURN_RECALL_LIMITS,
  type RecallLimits,
  MAP_CHANGE_SOURCES,
  type MapChangeSource,
  type SiteToolRecord,
  type MemoryBackend,
  type MemoryMode,
  type MemoryModelRequest,
  type ConversationReference,
  type MemoryProvenance,
  type MemoryServerStatus,
  type MemorySettings,
  type MemoryState,
  type RecalledMemory,
} from './types';

const REQUIRED_TOOLS = ['retain', 'recall', 'delete', 'consolidate'] as const;
// Optional in the contract: without all four, the app keeps no agent maps.
const MAP_TOOLS = [
  'map_get',
  'map_put',
  'map_delete',
  'map_list',
  'site_tool_get',
  'site_tool_put',
  'site_tool_delete',
] as const;
const EMBEDDING_MODEL = 'st:all-MiniLM-L6-v2';

// uv run --frozen syncs torch/transformers etc. on a cold machine before the
// server can answer `initialize` at all, which can take minutes; the SDK's
// own default request timeout (60s) is nowhere near enough for that first
// run, so connect() gets a much longer budget instead.
export const DEFAULT_CONNECT_TIMEOUT_MS = 15 * 60 * 1000;

/**
 * A retain can wait on the model (the server gives it 90 seconds) and queue
 * behind another write that is waiting too. The MCP default of 60 seconds
 * would cancel it first.
 */
export const RETAIN_TIMEOUT_MS = 5 * 60 * 1000;

// uv's own startup progress, and warnings from torch/transformers, can
// easily be tens of KB; keep draining all of it (never block the child) but
// stop actually logging after this many lines so a noisy first run can't
// flood the app's own logs.
const MAX_STDERR_LINES_LOGGED = 200;

export interface RestartBackoff {
  initialMs: number;
  maxMs: number;
  /** A server that stayed up this long crashed on its own, not in a loop: restart it promptly again. */
  stableMs: number;
}

export const DEFAULT_RESTART_BACKOFF: RestartBackoff = {
  initialMs: 1000,
  maxMs: 60_000,
  stableMs: 60_000,
};

const VALID_BACKENDS = new Set<MemoryBackend>(['milamem', 'goose', 'off']);
const VALID_MODES = new Set<MemoryMode>(['turn', 'tools', 'both']);

export interface MemoryHostLogger {
  info: (...args: unknown[]) => void;
  error: (...args: unknown[]) => void;
}

const defaultLogger: MemoryHostLogger = {
  info: (...args) => console.log('[skink-memory]', ...args),
  error: (...args) => console.error('[skink-memory]', ...args),
};

export interface MemoryHostOptions {
  /** Reads the app's persisted `skinkMemory` setting; validated here, never trusted raw. */
  readMemorySettings: () => unknown;
  storageDir: string;
  isPackaged: boolean;
  /** Overridable for tests; defaults to the real process env. */
  env?: Record<string, string | undefined>;
  logger?: MemoryHostLogger;
  /** Overridable for tests; defaults to DEFAULT_CONNECT_TIMEOUT_MS. */
  connectTimeoutMs?: number;
  /** A packaged app's installed server (memoryRuntime.ts); absent when run from the repo. */
  runtime?: MemoryRuntime;
  /** Overridable for tests; defaults to DEFAULT_RESTART_BACKOFF. */
  restartBackoff?: RestartBackoff;
  /**
   * Answers the memory server's model calls with the model goose is set to
   * use. Without it the server is offered no model and works without one.
   */
  complete?: (request: MemoryModelRequest) => Promise<string>;
}

export interface MemoryHost {
  /** Idempotent. Production calls this without awaiting, at app ready. */
  start: () => Promise<void>;
  recallForTurn: (sessionId: string, text: string) => Promise<RecalledMemory[]>;
  /** For the agent's own `recall` tool in modes 'tools'/'both' (memoryAgentServer.ts). */
  recallForAgent: (
    sessionId: string,
    query: string,
    topK?: number,
    withSource?: boolean
  ) => Promise<RecalledMemory[]>;
  retainUserTurn: (sessionId: string, text: string) => Promise<void>;
  retainObserved: (sessionId: string, site: string, text: string) => Promise<void>;
  retainInferred: (sessionId: string, site: string, text: string) => Promise<void>;
  retainConversation: (
    at: string,
    conversation: ConversationReference,
    text: string
  ) => Promise<void>;
  listMaps: () => Promise<Record<string, unknown> | null>;
  putMap: (
    sessionId: string,
    origin: string,
    body: unknown,
    source: MapChangeSource
  ) => Promise<boolean>;
  deleteMap: (origin: string) => Promise<boolean>;
  getSiteTool: (origin: string, name: string) => Promise<SiteToolRecord | null>;
  putSiteTool: (sessionId: string, origin: string, name: string, body: unknown) => Promise<boolean>;
  deleteSiteTool: (origin: string, name: string) => Promise<boolean>;
  getSettings: () => Promise<MemorySettings>;
  getStatus: () => Promise<MemoryServerStatus>;
  /** Starts or stops the server to match the current memory setting. */
  applySettings: () => Promise<void>;
  stop: () => Promise<void>;
}

/**
 * A packaged app installs memory only when the person turns it on, so it
 * starts off until they choose (onboarding asks). Run from the repo, the
 * server is already there and the usual default applies.
 */
export function withPackagedDefault(stored: unknown, isPackaged: boolean): unknown {
  if (!isPackaged) return stored;
  const value = isPlainObject(stored) ? stored : {};
  if (VALID_BACKENDS.has(value.backend as MemoryBackend)) return stored;
  return { ...resolveMemorySettings(value), backend: 'off' };
}

export function resolveMemorySettings(raw: unknown): MemorySettings {
  const value = isPlainObject(raw) ? raw : {};
  const backend = VALID_BACKENDS.has(value.backend as MemoryBackend)
    ? (value.backend as MemoryBackend)
    : DEFAULT_MEMORY_BACKEND;
  const mode = VALID_MODES.has(value.mode as MemoryMode)
    ? (value.mode as MemoryMode)
    : DEFAULT_MEMORY_MODE;
  return { backend, mode };
}

// The server gets no provider, model or key: it asks the app for a model over
// MCP sampling (`--llm client`), and the app answers through goose.
function buildChildEnv(
  env: Record<string, string | undefined>,
  storageDir: string
): Record<string, string> {
  const out: Record<string, string> = {};
  if (env.PATH) out.PATH = env.PATH;
  if (env.HOME) out.HOME = env.HOME;
  // Keeps the one-time embedding model download inside the app's own
  // storage dir (distro/memory/CONTRACT.md: "--storage holds everything").
  out.HF_HOME = path.join(storageDir, 'hf-cache');
  return out;
}

function toModelRequest(params: {
  systemPrompt?: string;
  messages: Array<{ role: 'user' | 'assistant'; content: unknown }>;
}): MemoryModelRequest {
  const messages = params.messages.map((message) => {
    const content = message.content as { type?: string; text?: unknown };
    if (content?.type !== 'text' || typeof content.text !== 'string') {
      throw new McpError(ErrorCode.InvalidParams, 'Only text messages are answered.');
    }
    return { role: message.role, text: content.text };
  });
  return { ...(params.systemPrompt && { system: params.systemPrompt }), messages };
}

export interface FindMemoryProjectDirOptions {
  isPackaged: boolean;
  cwd?: string;
}

/** Mirrors findGooseBinaryPath in gooseServe.ts: dev-only, relative to cwd. */
export function findMemoryProjectDir(options: FindMemoryProjectDirOptions): string | null {
  if (options.isPackaged) return null;
  const cwd = options.cwd ?? process.cwd();
  const candidate = path.join(cwd, '..', '..', 'distro', 'memory');
  try {
    if (fs.statSync(candidate).isDirectory()) return candidate;
  } catch {
    // Not found; memory is unavailable.
  }
  return null;
}

interface MemoryCommand {
  command: string;
  args: string[];
}

export function buildMemoryCommand(params: {
  env: Record<string, string | undefined>;
  storageDir: string;
  isPackaged: boolean;
  cwd?: string;
  installedServer?: string;
}): MemoryCommand | null {
  const override = params.env.SKINK_MEMORY_COMMAND;
  if (override) {
    let argv: unknown;
    try {
      argv = JSON.parse(override);
    } catch {
      return null;
    }
    if (!Array.isArray(argv) || argv.length === 0 || !argv.every((a) => typeof a === 'string')) {
      return null;
    }
    const [command, ...args] = argv as string[];
    return { command, args };
  }

  const serverArgs = [
    '--backend',
    'milamem',
    '--storage',
    params.storageDir,
    '--llm',
    'client',
    '--embedding',
    EMBEDDING_MODEL,
  ];
  if (params.installedServer) {
    return { command: params.installedServer, args: serverArgs };
  }

  const projectDir = findMemoryProjectDir({ isPackaged: params.isPackaged, cwd: params.cwd });
  if (!projectDir) return null;

  return {
    command: 'uv',
    args: ['run', '--frozen', '--project', projectDir, 'skink-memory', ...serverArgs],
  };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const RECALLABLE_SOURCES = new Set(['user_turn', 'import', 'observed', 'inferred', 'conversation']);

function isConversationSource(value: unknown): boolean {
  if (!isPlainObject(value)) return false;
  const { id, title, lines } = value;
  if (typeof id !== 'string' || id === '' || typeof title !== 'string') return false;
  if (!Array.isArray(lines) || lines.length !== 2) return false;
  const [first, last] = lines;
  return Number.isInteger(first) && Number.isInteger(last) && 0 <= first && first <= last;
}

function isValidProvenance(value: unknown): value is MemoryProvenance {
  if (!isPlainObject(value)) return false;
  const { source, chat_id, at, site, fragment } = value;
  if (typeof source !== 'string' || !RECALLABLE_SOURCES.has(source)) return false;
  if (typeof chat_id !== 'string') return false;
  if (typeof at !== 'string' || Number.isNaN(Date.parse(at))) return false;
  const siteIsOrigin = source === 'observed' || source === 'inferred';
  if (siteIsOrigin ? typeof site !== 'string' : site !== null) return false;
  if (fragment !== null) return false;
  if (source === 'conversation' && !isConversationSource(value.conversation)) return false;
  return true;
}

function isValidRecalledMemory(value: unknown): value is RecalledMemory {
  if (!isPlainObject(value)) return false;
  if (typeof value.content !== 'string') return false;
  if (!isValidProvenance(value.provenance)) return false;
  if (value.score !== undefined && typeof value.score !== 'number') return false;
  if (value.source !== undefined && typeof value.source !== 'string') return false;
  return true;
}

// The recall tool's maximum, so turn recall can still fill its own limit after
// leaving out what the chat already holds.
const TURN_RECALL_CANDIDATES = 10;

/**
 * Turn recall's copies stay in the chat's history, and the chat's own typed
 * messages are there verbatim, so giving either again only re-sends text the
 * model already has, on every later request of the chat.
 */
function withoutWhatTheChatHolds(sessionId: string, raw: unknown): unknown {
  if (!isPlainObject(raw) || !Array.isArray(raw.memories)) return raw;
  const given = new Set(recalledTexts(sessionId));
  return {
    ...raw,
    memories: raw.memories.filter(
      (entry) =>
        !isValidRecalledMemory(entry) ||
        !(
          given.has(entry.content) ||
          (entry.provenance.source === 'user_turn' && entry.provenance.chat_id === sessionId)
        )
    ),
  };
}

function sanitizeRecalledMemories(
  raw: unknown,
  limits: RecallLimits,
  maxMemories = limits.maxMemories,
  withSource = false
): RecalledMemory[] {
  if (!isPlainObject(raw) || !Array.isArray(raw.memories)) return [];
  const result: RecalledMemory[] = [];
  let totalChars = 0;
  for (const entry of raw.memories) {
    if (result.length >= maxMemories) break;
    if (!isValidRecalledMemory(entry)) continue;
    if (limits.minScore !== undefined && entry.score !== undefined && entry.score < limits.minScore)
      continue;
    const { source, ...memory } = entry;
    const kept: RecalledMemory =
      withSource && source !== undefined ? { ...memory, source } : memory;
    const chars = kept.content.length + (kept.source?.length ?? 0);
    if (chars > limits.maxCharsPerMemory) continue;
    if (totalChars + chars > limits.maxTotalChars) break;
    totalChars += chars;
    result.push(kept);
  }
  return newestFirst(result);
}

/** Everything recall put in front of the agent, for the disclosure guard. */
function recalledText(memories: RecalledMemory[]): string[] {
  return memories.flatMap((memory) =>
    memory.source === undefined ? [memory.content] : [memory.content, memory.source]
  );
}

/**
 * A user overrides or retracts a memory by saying something newer ("never
 * bring up Jan again" after "went on a date with Jan"), so the agent sees the
 * latest first. Ordering comes after the caps, which cut in the server's
 * relevance order, so the most relevant memory is never the one dropped.
 */
function newestFirst(memories: RecalledMemory[]): RecalledMemory[] {
  return [...memories].sort((a, b) => Date.parse(b.provenance.at) - Date.parse(a.provenance.at));
}

/**
 * StdioClientTransport always pipes the child's stderr into an internal
 * PassThrough once `stderr: 'pipe'` is set, but nothing reads that
 * PassThrough unless we do. Left undrained, backpressure travels all the
 * way back to the child's own stderr fd: once its pipe buffer fills (first-
 * run uv/torch output easily exceeds that), the child's writes to stderr
 * stall and it never gets to answer anything. Attaching this listener
 * before connect() keeps that path open for the process's whole lifetime.
 */
function forwardStderr(transport: StdioClientTransport, logger: MemoryHostLogger): void {
  // Typed as the generic `Stream` by the SDK; stderr: 'pipe' always makes
  // this a Readable (a PassThrough piped from the child's stderr) in practice.
  const stderr = transport.stderr as Readable | null;
  if (!stderr) return;
  stderr.setEncoding('utf8');
  let buffered = '';
  let linesLogged = 0;
  stderr.on('data', (chunk: string) => {
    buffered += chunk;
    let newlineIndex = buffered.indexOf('\n');
    while (newlineIndex !== -1) {
      const line = buffered.slice(0, newlineIndex);
      buffered = buffered.slice(newlineIndex + 1);
      if (linesLogged < MAX_STDERR_LINES_LOGGED) {
        logger.info(`[skink-memory server] ${line}`);
        linesLogged += 1;
      }
      newlineIndex = buffered.indexOf('\n');
    }
  });
}

export function createMemoryHost(options: MemoryHostOptions): MemoryHost {
  const logger = options.logger ?? defaultLogger;
  const env = options.env ?? process.env;
  const backoff = options.restartBackoff ?? DEFAULT_RESTART_BACKOFF;

  let status: MemoryServerStatus = 'idle';
  let client: Client | null = null;
  let connectPromise: Promise<void> | null = null;
  let closing: Promise<void> = Promise.resolve();
  let loggedUnavailable = false;
  let hasMapTools = false;
  let restartTimer: ReturnType<typeof setTimeout> | null = null;
  let restartAttempt = 0;
  let readyAt = 0;
  // Bumped by stop(), so a connect still in flight when the app stops the
  // server closes what it opened instead of leaving it running unowned.
  let stopGeneration = 0;

  function logUnavailableOnce(message: string, error?: unknown): void {
    if (loggedUnavailable) return;
    loggedUnavailable = true;
    if (error !== undefined) {
      logger.error(message, error);
    } else {
      logger.info(message);
    }
  }

  async function connect(): Promise<void> {
    const settings = resolveMemorySettings(options.readMemorySettings());
    if (settings.backend !== 'milamem') {
      status = 'disabled';
      return;
    }

    const runtime = options.runtime;
    if (runtime && runtime.status().state !== 'installed') {
      // The runtime's own status says what's happening; the host comes up
      // when it reports 'installed' (see the onStatus subscription below).
      runtime.ensureInstalled();
      status = 'disabled';
      return;
    }

    const generation = stopGeneration;
    status = 'connecting';
    // A server being stopped still holds the storage directory.
    await closing;
    const command = buildMemoryCommand({
      env,
      storageDir: options.storageDir,
      isPackaged: options.isPackaged,
      installedServer: runtime?.serverBinary(),
    });
    if (!command) {
      status = 'unavailable';
      logUnavailableOnce(
        'Skink memory: no server command available (distro/memory not found, or SKINK_MEMORY_COMMAND is invalid); memory is unavailable'
      );
      return;
    }

    const transport = new StdioClientTransport({
      command: command.command,
      args: command.args,
      env: buildChildEnv(env, options.storageDir),
      stderr: 'pipe',
    });
    forwardStderr(transport, logger);
    const complete = options.complete;
    const newClient = new Client(
      { name: 'skink-desktop', version: '0.0.0' },
      { capabilities: complete ? { sampling: {} } : {} }
    );
    if (complete) {
      newClient.setRequestHandler(
        CreateMessageRequestSchema,
        async (request): Promise<CreateMessageResult> => {
          const modelRequest = toModelRequest(request.params);
          try {
            const text = await complete(modelRequest);
            return { role: 'assistant', content: { type: 'text', text }, model: 'goose' };
          } catch {
            throw new McpError(ErrorCode.InternalError, 'The model could not answer.');
          }
        }
      );
    }

    try {
      await newClient.connect(transport, {
        timeout: options.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS,
      });
      const { tools } = await newClient.listTools();
      const names = new Set(tools.map((tool) => tool.name));
      const hasAllTools = REQUIRED_TOOLS.every((name) => names.has(name));
      if (!hasAllTools) {
        status = 'unavailable';
        logUnavailableOnce(
          'Skink memory: server is missing a required tool (retain, recall, delete, consolidate); memory is unavailable'
        );
        await newClient.close().catch(() => {});
        return;
      }
      if (
        generation !== stopGeneration ||
        resolveMemorySettings(options.readMemorySettings()).backend !== 'milamem'
      ) {
        status = 'disabled';
        closing = newClient.close().catch(() => {});
        await closing;
        return;
      }
      hasMapTools = MAP_TOOLS.every((name) => names.has(name));
      client = newClient;
      newClient.onclose = () => onServerClosed(newClient);
      readyAt = Date.now();
      status = 'ready';
    } catch (error) {
      status = 'unavailable';
      logUnavailableOnce('Skink memory: failed to connect to the memory server', error);
      await newClient.close().catch(() => {});
    }
  }

  // stop() clears `client` before closing it, so a close of the current
  // client is one the app didn't ask for: the server exited or crashed.
  function onServerClosed(closed: Client): void {
    if (client !== closed) return;
    client = null;
    connectPromise = null;
    if (Date.now() - readyAt >= backoff.stableMs) restartAttempt = 0;
    logger.error('Skink memory: the memory server stopped unexpectedly');
    scheduleRestart();
  }

  function scheduleRestart(): void {
    status = 'connecting';
    const delay = Math.min(backoff.initialMs * 2 ** restartAttempt, backoff.maxMs);
    restartAttempt += 1;
    logger.info(`Skink memory: restarting the memory server in ${delay}ms`);
    restartTimer = setTimeout(() => void restart(), delay);
  }

  async function restart(): Promise<void> {
    restartTimer = null;
    connectPromise = null;
    await start();
    if (
      status === 'unavailable' &&
      resolveMemorySettings(options.readMemorySettings()).backend === 'milamem'
    ) {
      scheduleRestart();
    }
  }

  function cancelRestart(): void {
    if (restartTimer) clearTimeout(restartTimer);
    restartTimer = null;
  }

  function start(): Promise<void> {
    cancelRestart();
    if (!connectPromise) {
      connectPromise = connect();
    }
    return connectPromise;
  }

  function readyClient(): Client | null {
    return status === 'ready' ? client : null;
  }

  /**
   * connect() only ever runs once, kicked off at app ready. If the backend
   * was 'goose'/'off' then and the user switches to 'milamem' in the same
   * session, status is stuck at 'disabled' forever unless something kicks
   * a fresh attempt. This never retries a settled 'unavailable' (a real
   * failure needs a later explicit start() or an app restart, not a retry
   * on every turn) or interrupts a 'connecting'/'ready' host. A server that
   * stops after it was ready is restarted by onServerClosed instead.
   */
  function maybeAutoStart(backend: MemoryBackend): void {
    if (backend !== 'milamem') return;
    if (status === 'idle' || status === 'disabled') {
      connectPromise = null;
      void start();
    }
  }

  async function recallForTurn(sessionId: string, text: string): Promise<RecalledMemory[]> {
    const settings = resolveMemorySettings(options.readMemorySettings());
    maybeAutoStart(settings.backend);
    if (settings.backend !== 'milamem') return [];

    // Never waits on a still-connecting server: the first run can take
    // minutes to install its embedding model, and a turn can't block on that.
    const activeClient = readyClient();
    if (!activeClient) return [];

    const query = text.slice(0, RECALL_QUERY_MAX_CHARS);
    if (!query.trim()) return [];

    try {
      const params: CallToolRequest['params'] = {
        name: 'recall',
        arguments: { query, top_k: TURN_RECALL_CANDIDATES },
      };
      const result = await activeClient.callTool(params, undefined, {
        timeout: TURN_RECALL_LIMITS.timeoutMs,
      });
      if (result.isError) return [];
      const memories = sanitizeRecalledMemories(
        withoutWhatTheChatHolds(sessionId, result.structuredContent),
        TURN_RECALL_LIMITS
      );
      noteRecalled(
        sessionId,
        memories.map((memory) => memory.content)
      );
      return memories;
    } catch {
      return [];
    }
  }

  /**
   * Same client and not-ready behavior as recallForTurn (empty list, never an
   * error the agent could read internals from), but serves the agent's own
   * `recall` tool: it takes the query and top_k the tool call carried, and
   * applies the agent's larger limits instead of turn memory's.
   */
  async function recallForAgent(
    sessionId: string,
    query: string,
    topK?: number,
    withSource = false
  ): Promise<RecalledMemory[]> {
    const settings = resolveMemorySettings(options.readMemorySettings());
    maybeAutoStart(settings.backend);
    if (settings.backend !== 'milamem') return [];

    const activeClient = readyClient();
    if (!activeClient) return [];

    const trimmedQuery = query.slice(0, RECALL_QUERY_MAX_CHARS);
    if (!trimmedQuery.trim()) return [];

    const requested =
      topK !== undefined && Number.isFinite(topK)
        ? Math.trunc(topK)
        : AGENT_RECALL_LIMITS.defaultMemories;
    const clampedTopK = Math.min(AGENT_RECALL_LIMITS.maxMemories, Math.max(1, requested));

    try {
      const params: CallToolRequest['params'] = {
        name: 'recall',
        arguments: {
          query: trimmedQuery,
          top_k: clampedTopK,
          ...(withSource ? { with_source: true } : {}),
        },
      };
      const result = await activeClient.callTool(params, undefined, {
        timeout: AGENT_RECALL_LIMITS.timeoutMs,
      });
      if (result.isError) return [];
      const memories = sanitizeRecalledMemories(
        result.structuredContent,
        AGENT_RECALL_LIMITS,
        clampedTopK,
        withSource
      );
      noteRecalled(sessionId, recalledText(memories));
      return memories;
    } catch {
      return [];
    }
  }

  async function retain(provenance: MemoryProvenance, text: string): Promise<void> {
    const settings = resolveMemorySettings(options.readMemorySettings());
    maybeAutoStart(settings.backend);
    if (settings.backend !== 'milamem') return;
    if (!text.trim() || text.length > RETAIN_MAX_CHARS) return;

    const activeClient = readyClient();
    if (!activeClient) return;

    try {
      const params = {
        name: 'retain',
        arguments: { content: text },
        _meta: { 'skink/provenance': provenance },
      } as unknown as CallToolRequest['params'];
      const result = await activeClient.callTool(params, undefined, {
        timeout: RETAIN_TIMEOUT_MS,
      });
      if (result.isError) {
        logger.error('Skink memory: retain was refused', result);
      }
    } catch (error) {
      logger.error('Skink memory: retain failed', error);
    }
  }

  async function retainUserTurn(sessionId: string, text: string): Promise<void> {
    await retain(
      {
        source: 'user_turn',
        chat_id: sessionId,
        at: new Date().toISOString(),
        site: null,
        fragment: null,
      },
      text
    );
  }

  /**
   * SKK-57: what Skink observed in the web pane, and its own inferred guess
   * about what that says about the user. `site` is the episode's main
   * origin, set by the app (browsingEpisodes.ts), never by the agent: the
   * agent's endpoint offers `recall` alone (memoryAgentServer.ts).
   */
  async function retainObserved(sessionId: string, site: string, text: string): Promise<void> {
    await retain(
      {
        source: 'observed',
        chat_id: sessionId,
        at: new Date().toISOString(),
        site,
        fragment: null,
      },
      text
    );
  }

  async function retainInferred(sessionId: string, site: string, text: string): Promise<void> {
    await retain(
      {
        source: 'inferred',
        chat_id: sessionId,
        at: new Date().toISOString(),
        site,
        fragment: null,
      },
      text
    );
  }

  /**
   * What was said in a conversation Skink heard, naming the conversation and
   * the transcript lines it came from. Kept only when memory is on, like
   * every other retain.
   */
  async function retainConversation(
    at: string,
    conversation: ConversationReference,
    text: string
  ): Promise<void> {
    await retain(
      {
        source: 'conversation',
        chat_id: conversation.id,
        at,
        site: null,
        fragment: null,
        conversation,
      },
      text
    );
  }

  function mapClient(): Client | null {
    const settings = resolveMemorySettings(options.readMemorySettings());
    maybeAutoStart(settings.backend);
    if (settings.backend !== 'milamem' || !hasMapTools) return null;
    return readyClient();
  }

  async function callMapTool(
    activeClient: Client,
    name: string,
    args: Record<string, unknown>,
    meta?: Record<string, unknown>
  ): Promise<Record<string, unknown> | null> {
    try {
      const params = {
        name,
        arguments: args,
        ...(meta ? { _meta: meta } : {}),
      } as unknown as CallToolRequest['params'];
      const result = await activeClient.callTool(params);
      if (result.isError) {
        logger.error(`Skink memory: ${name} was refused`, result);
        return null;
      }
      const content = result.structuredContent;
      return isPlainObject(content) ? content : null;
    } catch (error) {
      logger.error(`Skink memory: ${name} failed`, error);
      return null;
    }
  }

  async function listMaps(): Promise<Record<string, unknown> | null> {
    const activeClient = mapClient();
    if (!activeClient) return null;
    const result = await callMapTool(activeClient, 'map_list', {});
    if (!result || !Array.isArray(result.maps)) return null;
    const byOrigin: Record<string, unknown> = {};
    for (const entry of result.maps) {
      if (isPlainObject(entry) && typeof entry.origin === 'string')
        byOrigin[entry.origin] = entry.body;
    }
    return byOrigin;
  }

  async function putMap(
    sessionId: string,
    origin: string,
    body: unknown,
    source: MapChangeSource
  ): Promise<boolean> {
    if (!MAP_CHANGE_SOURCES.includes(source) || !isPlainObject(body)) return false;
    const activeClient = mapClient();
    if (!activeClient) return false;
    const provenance = { source, chat_id: sessionId, at: new Date().toISOString() };
    const result = await callMapTool(
      activeClient,
      'map_put',
      { origin, body },
      { 'skink/provenance': provenance }
    );
    return result !== null;
  }

  async function deleteMap(origin: string): Promise<boolean> {
    const activeClient = mapClient();
    if (!activeClient) return false;
    const result = await callMapTool(activeClient, 'map_delete', { origin });
    return result?.deleted === true;
  }

  async function getSiteTool(origin: string, name: string): Promise<SiteToolRecord | null> {
    const activeClient = mapClient();
    if (!activeClient) return null;
    const result = await callMapTool(activeClient, 'site_tool_get', { origin, name });
    const tool = result?.tool;
    if (!isPlainObject(tool) || !isPlainObject(tool.body)) return null;
    const { code, inputSchema } = tool.body;
    return typeof code === 'string' && isPlainObject(inputSchema) ? { code, inputSchema } : null;
  }

  async function putSiteTool(
    sessionId: string,
    origin: string,
    name: string,
    body: unknown
  ): Promise<boolean> {
    if (!isPlainObject(body)) return false;
    const activeClient = mapClient();
    if (!activeClient) return false;
    const provenance = {
      source: 'agent_saved',
      chat_id: sessionId,
      at: new Date().toISOString(),
    };
    const result = await callMapTool(
      activeClient,
      'site_tool_put',
      { origin, name, body },
      { 'skink/provenance': provenance }
    );
    return result !== null;
  }

  async function deleteSiteTool(origin: string, name: string): Promise<boolean> {
    const activeClient = mapClient();
    if (!activeClient) return false;
    const result = await callMapTool(activeClient, 'site_tool_delete', { origin, name });
    return result?.deleted === true;
  }

  /** Call after the memory setting changes: starts the server for 'milamem' and stops it otherwise. */
  async function applySettings(): Promise<void> {
    const { backend } = resolveMemorySettings(options.readMemorySettings());
    if (backend === 'milamem') {
      maybeAutoStart(backend);
      return;
    }
    await options.runtime?.cancel();
    if (status === 'ready' || restartTimer) {
      status = 'disabled';
      await stop();
    }
  }

  async function getSettings(): Promise<MemorySettings> {
    return resolveMemorySettings(options.readMemorySettings());
  }

  async function stop(): Promise<void> {
    cancelRestart();
    stopGeneration += 1;
    const current = client;
    client = null;
    connectPromise = null;
    if (current) {
      closing = current.close().catch(() => {});
      await closing;
    }
  }

  options.runtime?.onStatus((runtimeStatus) => {
    if (runtimeStatus.state !== 'installed') return;
    maybeAutoStart(resolveMemorySettings(options.readMemorySettings()).backend);
  });

  return {
    start,
    getStatus: async () => status,
    recallForTurn,
    recallForAgent,
    retainUserTurn,
    retainObserved,
    retainInferred,
    retainConversation,
    listMaps,
    putMap,
    deleteMap,
    getSiteTool,
    putSiteTool,
    deleteSiteTool,
    getSettings,
    applySettings,
    stop,
  };
}

/** Matches the convention in pagesMcpServer.ts: a minimal structural type, so
 * tests never need the real 'electron' module (and its test-wide mock, which
 * only stubs ipcRenderer, never ipcMain). */
export interface IpcMainLike {
  handle(channel: string, listener: (...args: unknown[]) => unknown): void;
}

export function registerMemoryIpc(
  ipcMain: IpcMainLike,
  host: MemoryHost,
  runtime?: MemoryRuntime
): void {
  ipcMain.handle('skink-memory:get-settings', () => host.getSettings());
  ipcMain.handle('skink-memory:get-state', async (): Promise<MemoryState> => ({
    enabled: (await host.getSettings()).backend === 'milamem',
    server: await host.getStatus(),
    install: runtime ? runtime.status() : null,
  }));
  ipcMain.handle('skink-memory:retry-install', async () => {
    if ((await host.getSettings()).backend === 'milamem') runtime?.retry();
  });
  ipcMain.handle('skink-memory:recall-for-turn', (...args: unknown[]) => {
    const [, sessionId, text] = args as [unknown, string, string];
    return host.recallForTurn(String(sessionId), String(text));
  });
  ipcMain.handle('skink-memory:retain-user-turn', (...args: unknown[]) => {
    const [, sessionId, text] = args as [unknown, string, string];
    return host.retainUserTurn(String(sessionId), String(text));
  });
  ipcMain.handle('skink-memory:retain-observed', (...args: unknown[]) => {
    const [, sessionId, site, text] = args as [unknown, string, string, string];
    return host.retainObserved(String(sessionId), String(site), String(text));
  });
  ipcMain.handle('skink-memory:retain-inferred', (...args: unknown[]) => {
    const [, sessionId, site, text] = args as [unknown, string, string, string];
    return host.retainInferred(String(sessionId), String(site), String(text));
  });
  ipcMain.handle('skink-memory:retain-conversation', (...args: unknown[]) => {
    const [, at, conversation, text] = args;
    if (typeof at !== 'string' || Number.isNaN(Date.parse(at))) return;
    if (!isConversationSource(conversation) || typeof text !== 'string') return;
    const { id, title, lines } = conversation as ConversationReference;
    return host.retainConversation(at, { id, title, lines: [lines[0], lines[1]] }, text);
  });
  ipcMain.handle('skink-memory:list-maps', () => host.listMaps());
  ipcMain.handle('skink-memory:put-map', (...args: unknown[]) => {
    const [, sessionId, origin, body, source] = args as [
      unknown,
      string,
      string,
      unknown,
      MapChangeSource,
    ];
    return host.putMap(String(sessionId), String(origin), body, source);
  });
  ipcMain.handle('skink-memory:delete-map', (...args: unknown[]) => {
    const [, origin] = args as [unknown, string];
    return host.deleteMap(String(origin));
  });
  ipcMain.handle('skink-memory:get-site-tool', (_event, origin: unknown, name: unknown) =>
    host.getSiteTool(String(origin), String(name))
  );
  ipcMain.handle(
    'skink-memory:put-site-tool',
    (_event, sessionId: unknown, origin: unknown, name: unknown, body: unknown) =>
      host.putSiteTool(String(sessionId), String(origin), String(name), body)
  );
  ipcMain.handle('skink-memory:delete-site-tool', (_event, origin: unknown, name: unknown) =>
    host.deleteSiteTool(String(origin), String(name))
  );
}
