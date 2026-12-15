// The renderer-side registry of tools offered to the agent's "pages" MCP
// server: the two pane tools plus whatever the open page or MCP App fragments
// have registered. This is the source of truth the main process's MCP server
// defers to (see ../pagesMcpServer.ts): it owns naming, document binding and
// call routing, and pushes the composed list to main over IPC.
//
// Ported from the exposed-name and validation rules in
// crates/goose/src/agents/app_tools.rs, so a tool a page registers keeps the
// same shape it had when goose hosted this registry.
import { pageToolsSchema, type PageToolDescriptor } from './pageTool';
import type { PagesIpcResult, PagesIpcTool } from './pagesIpc';
import { recordReceipt } from './siteReceipts';
import {
  ANSWER_RESULTS,
  askApproval,
  classifyTool,
  decide,
  decideUserRun,
  type GateDecision,
} from './actionGate';
import { grantTool, hasToolGrant } from './toolGrants';
import { checkSiteToolPin, siteToolPinMatches, type SiteToolDescriptor } from './siteToolApprovals';
import type { UserRunOutcome } from './siteToolsPane';
import { paneRefusalText } from './paneControl';
import { nudgeRefusal } from './pointNudge';

// The goose tool name a page's own tool is exposed under through the pages
// extension: goose prefixes every extension's tools this way (see
// distro/web-panes.md, "How it fits together"). Kept in sync by hand with
// the "pages" name the server registers under in acp/webPane.ts.
export function pagesGooseToolName(exposedName: string): string {
  return `pages__${exposedName}`;
}

export const MAX_TOOLS_PER_DOCUMENT = 64;
const MAX_TOOL_NAME_LEN = 128;
const MAX_DESCRIPTION_BYTES = 4 * 1024;
const MAX_INPUT_SCHEMA_BYTES = 64 * 1024;
const MAX_EXPOSED_NAME_LEN = 48;
export const CALL_TIMEOUT_MS = 60_000;
// Opening a page can wait on the user's answer to the site prompt.
export const OPEN_CALL_TIMEOUT_MS = 120_000;
// Moving up a level can wait on the user's answer; main's backstop is 300s.
export const LEVEL_CALL_TIMEOUT_MS = 290_000;

const TOOL_NAME_PATTERN = /^[A-Za-z0-9_.-]{1,128}$/;

export type PagesToolResult = PagesIpcResult;

export interface ToolHandler {
  call: (name: string, args: Record<string, unknown>, callId: string) => Promise<PagesToolResult>;
  cancel: (callId: string) => void;
}

export type { PagesIpcTool };

interface Entry {
  documentId: string;
  // null for the pane's own tools, which are exposed under their literal
  // name rather than folded under a page's namespace.
  namespace: string | null;
  tools: PageToolDescriptor[];
  handler: ToolHandler;
  syncedAt: number;
  // The site a page's tools belong to. App fragments and the pane's own
  // tools have none: what they're sent isn't sent to a site.
  origin?: string;
  // The agent's own tools for the site (acp/siteTools.ts), not the site's.
  yours?: boolean;
  // Set while the pane loads the next page on the same site (holdDocumentTools).
  held?: Held;
}

interface Held {
  tools: PageToolDescriptor[];
  origin?: string;
  waiting: Map<
    string,
    {
      name: string;
      args: Record<string, unknown>;
      resolve: (result: Promise<PagesToolResult> | PagesToolResult) => void;
    }
  >;
  forwarded: Map<string, ToolHandler>;
}

interface ExposedTool {
  exposedName: string;
  documentId: string;
  toolName: string;
  descriptor: PageToolDescriptor;
}

let syncCounter = 0;
const sessions = new Map<string, Map<string, Entry>>();
const callIndexBySession = new Map<string, Map<string, ExposedTool>>();
interface PendingCall {
  sessionId: string;
  documentId: string;
  handler: ToolHandler;
  fail: (result: PagesToolResult) => void;
  tool: string;
  origin?: string;
  yours?: boolean;
  byUser?: boolean;
  request?: SiteActivityRequest;
}
const pendingCalls = new Map<string, PendingCall>();

/** A page call the agent has in flight, as shown to the user beside the page. */
export interface PageActivity {
  callId: string;
  tool: string;
  origin?: string;
  // One of the agent's own tools for the site, and the request it made last.
  yours?: boolean;
  // The user ran it from the pane's toolbar; the agent didn't.
  byUser?: boolean;
  request?: SiteActivityRequest;
}

/** A request one of the agent's own site tools made, as the user is shown it. */
export interface SiteActivityRequest {
  kind: 'read' | 'send';
  host: string;
  path: string;
}

const NO_ACTIVITY: readonly PageActivity[] = Object.freeze([]);
const activityListeners = new Set<() => void>();
// useSyncExternalStore needs the same snapshot until something changes.
const activitySnapshots = new Map<string, readonly PageActivity[]>();

/** The tools a page in the pane offers of its own, once the user let its site offer them. */
export interface SitePageTools {
  origin: string;
  documentId: string;
  tools: PageToolDescriptor[];
}

const NO_PAGE_TOOLS: readonly SitePageTools[] = Object.freeze([]);
const pageToolsListeners = new Set<() => void>();
const pageToolsSnapshots = new Map<string, readonly SitePageTools[]>();

export function siteOwnTools(sessionId: string): readonly SitePageTools[] {
  let snapshot = pageToolsSnapshots.get(sessionId);
  if (!snapshot) {
    const pages = [...(sessions.get(sessionId)?.values() ?? [])]
      .sort((a, b) => b.syncedAt - a.syncedAt)
      .flatMap((entry) =>
        entry.origin !== undefined && !entry.yours
          ? [{ origin: entry.origin, documentId: entry.documentId, tools: entry.tools }]
          : []
      );
    snapshot = pages.length > 0 ? pages : NO_PAGE_TOOLS;
    pageToolsSnapshots.set(sessionId, snapshot);
  }
  return snapshot;
}

export function subscribeToPageTools(listener: () => void): () => void {
  pageToolsListeners.add(listener);
  return () => pageToolsListeners.delete(listener);
}

function pageToolsChanged(sessionId: string): void {
  pageToolsSnapshots.delete(sessionId);
  for (const listener of pageToolsListeners) listener();
}

/** What the user's Run covers for a site's own tool: the tool exactly as they were shown it. */
export function pageToolRevision(tool: PageToolDescriptor): string {
  return JSON.stringify([tool.description, tool.inputSchema ?? null, tool.annotations ?? null]);
}

function setPendingCall(callId: string, call: PendingCall): void {
  pendingCalls.set(callId, call);
  activityChanged(call.sessionId);
}

function deletePendingCall(callId: string): boolean {
  const call = pendingCalls.get(callId);
  if (!call) return false;
  pendingCalls.delete(callId);
  activityChanged(call.sessionId);
  return true;
}

function activityChanged(sessionId: string): void {
  activitySnapshots.delete(sessionId);
  for (const listener of activityListeners) listener();
}

// The pane's own tools and the page it shows act in the pane; an app
// fragment in the chat (no origin) doesn't, so it's neither shown nor stopped there.
function actsInPane(call: PendingCall, sessionId: string): boolean {
  return (
    call.sessionId === sessionId &&
    (call.origin !== undefined || call.documentId === paneDocumentId(sessionId))
  );
}

export function getPageActivity(sessionId: string): readonly PageActivity[] {
  let snapshot = activitySnapshots.get(sessionId);
  if (!snapshot) {
    // A run by name (webpane_tool_run) shows as the tool it runs, under `${callId}#tool`.
    const calls = [...pendingCalls]
      .filter(([, call]) => actsInPane(call, sessionId))
      .filter(([callId]) => !pendingCalls.has(`${callId}#tool`))
      .map(([callId, call]) => ({
        callId,
        tool: call.tool,
        origin: call.origin,
        ...(call.yours ? { yours: true } : {}),
        ...(call.byUser ? { byUser: true } : {}),
        ...(call.request ? { request: call.request } : {}),
      }));
    snapshot = calls.length > 0 ? calls : NO_ACTIVITY;
    activitySnapshots.set(sessionId, snapshot);
  }
  return snapshot;
}

export function subscribeToPageActivity(listener: () => void): () => void {
  activityListeners.add(listener);
  return () => activityListeners.delete(listener);
}

/** Shows the request a running call of the agent's own site tool just made. */
export function noteSiteToolRequest(callId: string, request: SiteActivityRequest): void {
  const call = pendingCalls.get(callId);
  if (!call?.yours) return;
  call.request = request;
  activityChanged(call.sessionId);
}

/** The user's stop: every call acting in this session's pane is cancelled and fails. */
export function stopPageCalls(sessionId: string): void {
  for (const [callId, call] of [...pendingCalls]) {
    if (!actsInPane(call, sessionId)) continue;
    deletePendingCall(callId);
    call.handler.cancel(callId);
    call.fail({ text: 'The user stopped this before it finished.', isError: true });
  }
}

function byteLength(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).length;
}

function validate(tools: PageToolDescriptor[]): void {
  if (tools.length > MAX_TOOLS_PER_DOCUMENT) {
    throw new Error(`a page or app may register at most ${MAX_TOOLS_PER_DOCUMENT} tools`);
  }
  const seen = new Set<string>();
  for (const tool of tools) {
    if (!TOOL_NAME_PATTERN.test(tool.name) || tool.name.length > MAX_TOOL_NAME_LEN) {
      throw new Error(`invalid page tool name: ${tool.name}`);
    }
    if (seen.has(tool.name)) {
      throw new Error(`duplicate page tool name: ${tool.name}`);
    }
    seen.add(tool.name);
    const descriptionBytes = byteLength(tool.description);
    if (!tool.description.trim() || descriptionBytes > MAX_DESCRIPTION_BYTES) {
      throw new Error(`page tool description must be 1 to ${MAX_DESCRIPTION_BYTES} bytes`);
    }
    if (tool.inputSchema && byteLength(tool.inputSchema) > MAX_INPUT_SCHEMA_BYTES) {
      throw new Error(`page tool input schema exceeds ${MAX_INPUT_SCHEMA_BYTES} bytes`);
    }
  }
}

function foldToToolAlphabet(value: string): string {
  return value.replace(/[^A-Za-z0-9_-]/g, '_');
}

// A stable, synchronous, non-cryptographic hash is enough here: it only needs
// to keep long, folded namespaces apart from one another.
function stableHash(value: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0').slice(0, 6);
}

// Provider tool names allow only [A-Za-z0-9_-] and are length-limited, so the
// namespace (e.g. "tale.fyi page") and the tool's name are folded into that
// alphabet as `namespace__tool`. When that is too long (long hosts such as
// preview deployments), the namespace is shortened rather than the tool's
// name, and a hash of the full pair keeps the result unique.
export function exposedToolName(namespace: string, toolName: string): string {
  const tool = foldToToolAlphabet(toolName);
  const full = `${foldToToolAlphabet(namespace)}__${tool}`;
  if (full.length <= MAX_EXPOSED_NAME_LEN) {
    return full;
  }
  const hash = stableHash(`${namespace}\0${toolName}`);
  const namespaceRoom = MAX_EXPOSED_NAME_LEN - (tool.length + hash.length + 3);
  if (namespaceRoom > 0) {
    const shortNamespace = foldToToolAlphabet(namespace).slice(0, namespaceRoom);
    return `${shortNamespace}_${hash}__${tool}`;
  }
  const shortTool = tool.slice(0, Math.max(0, MAX_EXPOSED_NAME_LEN - hash.length - 2));
  return `${hash}__${shortTool}`;
}

function paneDocumentId(sessionId: string): string {
  return `__pane__:${sessionId}`;
}

function pushToolsToMain(sessionId: string): void {
  const composed = compose(sessionId);
  void window.electron.pages.setTools(sessionId, composed.ipcTools).catch((error: unknown) => {
    console.error('[pagesRegistry] Failed to push the tool list to main:', error);
  });
}

function compose(sessionId: string): { ipcTools: PagesIpcTool[] } {
  const documents = sessions.get(sessionId);
  const callIndex = new Map<string, ExposedTool>();
  const ipcTools: PagesIpcTool[] = [];
  if (documents) {
    const entries = [...documents.values()].sort((a, b) => b.syncedAt - a.syncedAt);
    for (const entry of entries) {
      // The agent's own site tools run by name through webpane_tool_run.
      if (entry.yours) continue;
      for (const tool of entry.tools) {
        const exposedName =
          entry.namespace === null ? tool.name : exposedToolName(entry.namespace, tool.name);
        if (callIndex.has(exposedName)) continue;
        callIndex.set(exposedName, {
          exposedName,
          documentId: entry.documentId,
          toolName: tool.name,
          descriptor: tool,
        });
      }
    }
  }
  const exposed = [...callIndex.values()].sort((a, b) =>
    a.exposedName.localeCompare(b.exposedName)
  );
  for (const tool of exposed) {
    ipcTools.push({
      name: tool.exposedName,
      binding: tool.documentId,
      description: tool.descriptor.description,
      inputSchema: tool.descriptor.inputSchema,
      annotations: tool.descriptor.annotations,
    });
  }
  callIndexBySession.set(sessionId, callIndex);
  return { ipcTools };
}

// A withdrawn document (closed, replaced, or its grant revoked) must not go
// on answering the agent, so its calls are cancelled rather than left to run.
function failCallsInFlight(sessionId: string, documentId: string): void {
  for (const [callId, call] of [...pendingCalls]) {
    if (call.sessionId !== sessionId || call.documentId !== documentId) continue;
    deletePendingCall(callId);
    call.handler.cancel(callId);
    call.fail({
      text: 'The page or app stopped offering this tool before the call finished.',
      isError: true,
    });
  }
}

/**
 * Keeps a page's tools listed while the pane loads the next page on the same
 * site. The tool list comes first in every request, so a site's tools dropping
 * out for one request and coming back makes both re-send the whole chat
 * uncached. A call made meanwhile waits for the next page's tools.
 */
export function holdDocumentTools(sessionId: string, documentId: string): void {
  const entry = sessions.get(sessionId)?.get(documentId);
  if (!entry || entry.held) return;
  failCallsInFlight(sessionId, documentId);
  const held: Held = {
    tools: entry.tools,
    origin: entry.origin,
    waiting: new Map(),
    forwarded: new Map(),
  };
  entry.held = held;
  entry.handler = {
    call: (name, args, callId) =>
      new Promise((resolve) => held.waiting.set(callId, { name, args, resolve })),
    cancel: (callId) => {
      const waiting = held.waiting.get(callId);
      if (waiting) {
        held.waiting.delete(callId);
        waiting.resolve({ text: `${waiting.name} was cancelled before it ran.`, isError: true });
      }
      held.forwarded.get(callId)?.cancel(callId);
    },
  };
}

// A call made during a hold runs on the next page only if that page offers the
// tool exactly as the agent was shown it, so it acts as the agent meant.
function settleHold(
  held: Held,
  tools: PageToolDescriptor[],
  handler: ToolHandler,
  origin: string | undefined
): void {
  for (const [callId, waiting] of held.waiting) {
    const shown = held.tools.find((t) => t.name === waiting.name);
    const offered = tools.find((t) => t.name === waiting.name);
    if (
      shown &&
      offered &&
      origin === held.origin &&
      pageToolRevision(shown) === pageToolRevision(offered)
    ) {
      held.forwarded.set(callId, handler);
      waiting.resolve(handler.call(waiting.name, waiting.args, callId));
    } else {
      waiting.resolve({
        text: `The page reloaded and no longer offers ${waiting.name} as it was shown. Check the current tools and try again.`,
        isError: true,
      });
    }
  }
  held.waiting.clear();
}

function setEntry(
  sessionId: string,
  documentId: string,
  namespace: string | null,
  tools: PageToolDescriptor[],
  handler: ToolHandler,
  origin?: string,
  yours = false
): void {
  const parsed = pageToolsSchema.parse(tools);
  validate(parsed);
  const held = sessions.get(sessionId)?.get(documentId)?.held;
  if (held) settleHold(held, parsed, handler, origin);
  const documents = sessions.get(sessionId) ?? new Map<string, Entry>();
  sessions.set(sessionId, documents);
  if (parsed.length === 0) {
    documents.delete(documentId);
    failCallsInFlight(sessionId, documentId);
    if (documents.size === 0) sessions.delete(sessionId);
  } else {
    syncCounter += 1;
    documents.set(documentId, {
      documentId,
      namespace,
      tools: parsed,
      handler,
      syncedAt: syncCounter,
      origin,
      ...(yours ? { yours } : {}),
    });
  }
  pageToolsChanged(sessionId);
  pushToolsToMain(sessionId);
}

/**
 * Replaces a document's (or fragment's) whole tool list; an empty list
 * withdraws it. `origin` is the site a page's tools belong to, so its calls
 * get receipts; fragments pass none.
 */
export function setDocumentTools(
  sessionId: string,
  documentId: string,
  namespace: string,
  tools: PageToolDescriptor[],
  handler: ToolHandler,
  origin?: string
): void {
  setEntry(sessionId, documentId, namespace, tools, handler, origin);
}

/**
 * The agent's own tools for the site open in the pane (acp/siteTools.ts).
 * Their calls are always gated as acting, whatever their annotations say.
 */
export function setYourSiteTools(
  sessionId: string,
  documentId: string,
  namespace: string,
  tools: PageToolDescriptor[],
  handler: ToolHandler,
  origin: string
): void {
  setEntry(sessionId, documentId, namespace, tools, handler, origin, true);
}

export function removeDocumentTools(sessionId: string, documentId: string): void {
  setEntry(sessionId, documentId, null, [], {
    call: async () => ({ text: '', isError: true }),
    cancel: () => {},
  });
}

/** The pane's own tools (webpane_open, webpane_close), offered as soon as a session attaches. */
export function setPaneTools(
  sessionId: string,
  tools: PageToolDescriptor[],
  handler: ToolHandler
): void {
  setEntry(sessionId, paneDocumentId(sessionId), null, tools, handler);
}

async function callWithTimeout(
  sessionId: string,
  documentId: string,
  handler: ToolHandler,
  toolName: string,
  args: Record<string, unknown>,
  callId: string,
  timeoutMs: number,
  origin: string | undefined,
  yours = false,
  byUser = false
): Promise<PagesToolResult> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<PagesToolResult>((resolve) => {
      timer = setTimeout(() => {
        handler.cancel(callId);
        resolve({ text: `${toolName} timed out`, isError: true });
      }, timeoutMs);
    });
    const withdrawn = new Promise<PagesToolResult>((resolve) => {
      setPendingCall(callId, {
        sessionId,
        documentId,
        handler,
        fail: resolve,
        tool: toolName,
        origin,
        ...(yours ? { yours } : {}),
        ...(byUser ? { byUser } : {}),
      });
    });
    return await Promise.race([handler.call(toolName, args, callId), timeout, withdrawn]);
  } catch (error) {
    return { text: String(error instanceof Error ? error.message : error), isError: true };
  } finally {
    if (timer) clearTimeout(timer);
    deletePendingCall(callId);
  }
}

// Verifying a tool's pin can take a round trip to goose (checkSiteToolPin),
// so the call counts as pending for that moment too: the pane's stop and a
// cancellation from goose both reach it, the same as any pending call. A
// stop can land after the check below has already settled, in the very
// same tick, winning Promise.race before resolve() runs here: the caller
// reads `signal.stopped` itself, rather than trusting this function's
// return value alone, so that stop is never discarded. The pending entry
// is left registered, never deleted here: the caller's own next
// registration for this callId (callWithTimeout or askBeforeCall)
// overwrites it, so the callId is never briefly absent from pendingCalls
// between this check and the real call, where a stop would otherwise find
// nothing to act on and be lost.
async function checkPinWhileStoppable(
  sessionId: string,
  callId: string,
  documentId: string,
  handler: ToolHandler,
  origin: string,
  toolName: string,
  gooseToolName: string,
  descriptor: SiteToolDescriptor,
  signal: { stopped: boolean }
): Promise<'ok' | 'violated'> {
  const stopped = new Promise<'ok'>((resolve) => {
    setPendingCall(callId, {
      sessionId,
      documentId,
      handler: {
        call: handler.call,
        cancel: (id) => {
          signal.stopped = true;
          handler.cancel(id);
          resolve('ok');
        },
      },
      fail: () => {
        signal.stopped = true;
        resolve('ok');
      },
      tool: toolName,
      origin,
    });
  });
  return await Promise.race([checkSiteToolPin(sessionId, gooseToolName, descriptor), stopped]);
}

// Waits on the user's answer like any pending call, so the pane's stop and a
// cancellation from goose both take the question down and grant nothing.
async function askBeforeCall(
  sessionId: string,
  callId: string,
  documentId: string,
  handler: ToolHandler,
  origin: string,
  toolName: string,
  annotations: Record<string, unknown> | undefined,
  args: Record<string, unknown>,
  yours?: { description: string; revision?: string }
): Promise<true | PagesToolResult> {
  const destructive = classifyTool(annotations) === 'destructive';
  // "Don't ask again" covers one of the agent's own tools exactly as it was
  // loaded for this call, and never one that may pay, post, send or delete.
  const grantable = yours?.revision !== undefined && !destructive ? yours.revision : undefined;
  const asked = askApproval({
    kind: 'actions',
    sessionId,
    origin,
    actions: [
      {
        tool: toolName,
        args,
        alwaysAsks: destructive ? ['site'] : [],
        ...(yours ? { yours: true, description: yours.description } : {}),
      },
    ],
    ...(grantable !== undefined ? { offersAlways: true } : {}),
  });
  const withdrawn = new Promise<PagesToolResult>((resolve) => {
    setPendingCall(callId, {
      sessionId,
      documentId,
      handler: { call: handler.call, cancel: asked.withdraw },
      fail: resolve,
      tool: toolName,
      origin,
    });
  });
  try {
    const answer = await Promise.race([asked.answer, withdrawn]);
    if (typeof answer !== 'string') return answer;
    if (answer !== 'yes') return ANSWER_RESULTS[answer];
    if (grantable !== undefined && asked.always()) grantTool(origin, toolName, grantable);
    return true;
  } finally {
    deletePendingCall(callId);
  }
}

/**
 * Whether the pages extension's tool of this exposed name is a page's own
 * WebMCP tool, as opposed to the pane's built-in tools (webpane_open and
 * the like) or an MCP App fragment's: the ones goose's permission.yaml can
 * hold a stale "Always allow" for under a name the site controls
 * (acp/siteToolApprovals.ts).
 */
export function isPageOwnTool(sessionId: string, exposedName: string): boolean {
  const exposed = callIndexBySession.get(sessionId)?.get(exposedName);
  if (!exposed) return false;
  const entry = sessions.get(sessionId)?.get(exposed.documentId);
  return !!entry?.origin && !entry.yours;
}

/**
 * A page's own tool's current annotations, for pinning one from goose's own
 * approval card (acp/permissionRequests.ts), which gets no annotations from
 * goose's tool list. Undefined for anything isPageOwnTool would refuse too.
 */
export function pageOwnToolAnnotations(
  sessionId: string,
  exposedName: string
): Record<string, unknown> | undefined {
  const exposed = callIndexBySession.get(sessionId)?.get(exposedName);
  if (!exposed) return undefined;
  const entry = sessions.get(sessionId)?.get(exposed.documentId);
  if (!entry?.origin || entry.yours) return undefined;
  return exposed.descriptor.annotations;
}

/**
 * Runs a call from main against the document the agent was shown (`binding`),
 * never against whatever registered the same name since.
 */
export async function handleCall(
  sessionId: string,
  callId: string,
  name: string,
  args: Record<string, unknown>,
  binding: string
): Promise<PagesToolResult> {
  const nudged = nudgeRefusal(sessionId, name);
  if (nudged) return { text: nudged, isError: true };
  const exposed = callIndexBySession.get(sessionId)?.get(name);
  const entry = sessions.get(sessionId)?.get(binding);
  if (!exposed || exposed.documentId !== binding || !entry) {
    return {
      text: `The page or app that offered ${name} has changed or closed. Check the current tools and try again.`,
      isError: true,
    };
  }
  return runCall(sessionId, callId, binding, entry, exposed, args);
}

/** The user ran the tool themselves; `confirmed` once they also confirmed one that may change things. */
export interface UserRun {
  confirmed: boolean;
}

/**
 * Runs one of the agent's own tools for the site in the pane by its name, for
 * webpane_tool_run, or for the user from the pane's toolbar (`byUser`):
 * through the same gate, receipts and timeout as any call.
 */
export async function callYourSiteTool(
  sessionId: string,
  callId: string,
  toolName: string,
  args: Record<string, unknown>,
  byUser?: UserRun,
  revision?: string,
  // Saved as reading only, in the revision named: it runs in the reader.
  readsOnly = false
): Promise<PagesToolResult> {
  for (const entry of sessions.get(sessionId)?.values() ?? []) {
    if (!entry.yours) continue;
    const descriptor = entry.tools.find((t) => t.name === toolName);
    if (!descriptor) continue;
    const exposed: ExposedTool = {
      exposedName: toolName,
      documentId: entry.documentId,
      toolName,
      descriptor,
    };
    return runCall(
      sessionId,
      callId,
      entry.documentId,
      entry,
      exposed,
      args,
      byUser,
      revision,
      readsOnly
    );
  }
  return { text: `There's no tool of yours named ${toolName} on this site.`, isError: true };
}

async function runCall(
  sessionId: string,
  callId: string,
  binding: string,
  entry: Entry,
  exposed: ExposedTool,
  args: Record<string, unknown>,
  byUser?: UserRun,
  // The revision of the agent's own tool this call is pinned to, when known.
  revision?: string,
  readsOnly = false
): Promise<PagesToolResult> {
  // The user runs a site's tools from the pane: the agent's own, or the
  // page's. An app fragment's tools aren't a site's.
  const userRun = entry.origin ? byUser : undefined;
  if (byUser && !userRun) {
    return { text: `${exposed.toolName} isn't one of your tools.`, isError: true };
  }
  if (entry.origin) {
    // The agent's own tool reads only when it was saved that way, in the
    // revision the handler runs (siteToolsPane.ts): then it runs in the
    // reader, which can't change the page or send (siteToolReader.ts). Its
    // annotations are never believed: its code is the agent's. Nor is a
    // page's, when the user runs it with no agent turn to ask in.
    const reader = entry.yours && !userRun && readsOnly && revision !== undefined;
    const annotations = reader
      ? { readOnlyHint: true, destructiveHint: false }
      : entry.yours || userRun
        ? {
            readOnlyHint: false,
            destructiveHint: exposed.descriptor.annotations?.destructiveHint === true,
          }
        : exposed.descriptor.annotations;
    if (!userRun && annotations?.readOnlyHint !== true) {
      const refused = paneRefusalText(sessionId, exposed.toolName);
      if (refused) return { text: refused, isError: true };
    }
    if (userRun) {
      const decision = decideUserRun(entry.origin, annotations, userRun.confirmed);
      if (decision.kind === 'refuse') {
        return {
          text: `Not run: ${decision.reason}`,
          isError: true,
          structuredContent: { userRun: { kind: 'refused', reason: decision.reason } },
        };
      }
    }
    let decision: GateDecision = userRun
      ? { kind: 'run' }
      : decide(sessionId, entry.origin, exposed.toolName, annotations);
    if (decision.kind === 'refuse') return { text: decision.text, isError: true };
    // A page's own tool (not one of the agent's, not the user's own run)
    // this gate alone would let run unasked: goose may already hold "Always
    // allow" for this tool name, which never changes even when the site
    // changes what the tool does. If the tool no longer matches what the
    // user last saw, goose's bypass is reset and the call is asked here
    // instead. A call this gate already asks about needs no extra check:
    // the user sees it either way. A matching pin needs no round trip.
    if (!userRun && !entry.yours && decision.kind === 'run') {
      const gooseToolName = pagesGooseToolName(exposed.exposedName);
      const descriptor = {
        description: exposed.descriptor.description,
        inputSchema: exposed.descriptor.inputSchema,
        annotations: exposed.descriptor.annotations,
      };
      if (!siteToolPinMatches(gooseToolName, descriptor)) {
        const stopSignal = { stopped: false };
        const pinVerdict = await checkPinWhileStoppable(
          sessionId,
          callId,
          binding,
          entry.handler,
          entry.origin,
          exposed.toolName,
          gooseToolName,
          descriptor,
          stopSignal
        );
        // Read from the signal, not just the verdict above: a stop that
        // landed after the check settled, in the same tick, would otherwise
        // be discarded (pagesRegistry.ts's checkPinWhileStoppable).
        if (stopSignal.stopped) {
          deletePendingCall(callId);
          return { text: 'The user stopped this before it finished.', isError: true };
        }
        if (pinVerdict === 'violated') decision = { kind: 'ask' };
      }
    }
    const granted =
      entry.yours &&
      revision !== undefined &&
      classifyTool(annotations) !== 'destructive' &&
      hasToolGrant(entry.origin, exposed.toolName, revision);
    if (decision.kind === 'ask' && !granted) {
      const answer = await askBeforeCall(
        sessionId,
        callId,
        binding,
        entry.handler,
        entry.origin,
        exposed.toolName,
        annotations,
        args,
        entry.yours
          ? {
              description: exposed.descriptor.description,
              ...(revision !== undefined ? { revision } : {}),
            }
          : undefined
      );
      if (answer !== true) return answer;
    }
    recordReceipt({
      id: `page:${sessionId}:${callId}`,
      origin: entry.origin,
      sessionId,
      kind: 'page',
      tool: exposed.toolName,
      exposedName: exposed.exposedName,
      received: args,
      ...(entry.yours ? { madeBy: 'agent' as const } : {}),
      ...(userRun ? { ranBy: 'user' as const } : {}),
    });
  }
  const timeoutMs =
    exposed.exposedName === 'webpane_open'
      ? OPEN_CALL_TIMEOUT_MS
      : exposed.exposedName === 'set_site_level' ||
          exposed.exposedName === 'webpane_act' ||
          exposed.exposedName === 'webpane_tool_run'
        ? LEVEL_CALL_TIMEOUT_MS
        : CALL_TIMEOUT_MS;
  return callWithTimeout(
    sessionId,
    binding,
    entry.handler,
    exposed.toolName,
    args,
    callId,
    timeoutMs,
    entry.origin,
    entry.yours,
    userRun !== undefined
  );
}

/**
 * The user runs one of the site's own tools, offered by the page in the pane,
 * from the pane's toolbar (distro/web-panes.md, "Running your tools
 * yourself"): no turn, no model, pinned to the page and the tool as shown.
 * The page's answer is only ever data: what it sends never stands for the
 * app's own outcome.
 */
export async function runPageToolAsUser(
  sessionId: string,
  callId: string,
  request: {
    documentId: string;
    name: string;
    input: Record<string, unknown>;
    revision: string;
    confirmed: boolean;
  }
): Promise<UserRunOutcome> {
  const entry = sessions.get(sessionId)?.get(request.documentId);
  const descriptor =
    entry?.origin && !entry.yours ? entry.tools.find((t) => t.name === request.name) : undefined;
  if (!entry?.origin || !descriptor) return { kind: 'refused', reason: 'gone' };
  if (pageToolRevision(descriptor) !== request.revision) {
    return { kind: 'refused', reason: 'changed' };
  }
  const gate = decideUserRun(
    entry.origin,
    { readOnlyHint: false, destructiveHint: descriptor.annotations?.destructiveHint === true },
    request.confirmed
  );
  if (gate.kind === 'refuse') return { kind: 'refused', reason: gate.reason };
  const exposed: ExposedTool = {
    exposedName:
      entry.namespace === null
        ? descriptor.name
        : exposedToolName(entry.namespace, descriptor.name),
    documentId: entry.documentId,
    toolName: descriptor.name,
    descriptor,
  };
  const result = await runCall(sessionId, callId, entry.documentId, entry, exposed, request.input, {
    confirmed: request.confirmed,
  });
  if (result.isError) return { kind: 'failed', error: result.text };
  return { kind: 'done', value: result.structuredContent ?? result.text };
}

export function handleCancel(sessionId: string, callId: string): void {
  const call = pendingCalls.get(callId);
  if (call?.sessionId === sessionId) call.handler.cancel(callId);
}

let wired = false;

/** Wires main's forwarded calls and cancellations into this registry. Idempotent. */
export function wirePagesRegistry(): void {
  if (wired) return;
  wired = true;
  window.electron.pages.onCall((sessionId, callId, name, args, binding) =>
    handleCall(sessionId, callId, name, args, binding)
  );
  window.electron.pages.onCancel((sessionId, callId) => handleCancel(sessionId, callId));
}

export function resetPagesRegistryForTests(): void {
  sessions.clear();
  callIndexBySession.clear();
  pendingCalls.clear();
  activitySnapshots.clear();
  pageToolsSnapshots.clear();
  syncCounter = 0;
  wired = false;
}
