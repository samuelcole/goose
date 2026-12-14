import { MAX_NAVIGATION_CHARS, NAVIGATION_SCRIPT } from './webPaneNavigation';
import log from './utils/logger';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import {
  app,
  ipcMain,
  session,
  webContents,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
  type WebContents,
  type WebPreferences,
} from 'electron';
import {
  clearHighlight,
  disposeInspect,
  forgetRefs,
  newInspectState,
  pointAt,
  pointAtPassage,
  snapshotPage,
  type InspectState,
  type PassageResult,
  type PointResult,
  type WebPaneSnapshot,
} from './webPaneInspect';
import {
  actOn,
  asActRequest,
  describeRefs,
  type ActRequest,
  type ActResult,
  type ActTarget,
  type DescribedTarget,
} from './webPaneAct';
import { sanitizeIncomingPayload, type ObservedAction, type ObservedField } from './webPaneObserve';
import { looksSignedIn } from './webPaneSignedIn';

export type {
  ActRequest,
  ActResult,
  ActTarget,
  DescribedTarget,
  PassageResult,
  PointResult,
  WebPaneSnapshot,
};
export type { ObservedAction, ObservedField };

// A web pane is a real top-level page shown beside a chat: one per chat, per
// window. Pages get their own persistent profile, so a site keeps its storage,
// and nothing granted to goose's own UI applies to them.
//
// The page is a <webview> in goose's own layout, so app UI stacks over it like
// over anything else. The renderer only places it: main pins every guest's
// settings when it attaches, and loads and drives the page itself.
export const WEB_PANE_PARTITION = 'persist:goose-web';
const PARTITION = WEB_PANE_PARTITION;
const ALLOWED_PERMISSIONS = new Set(['clipboard-sanitized-write', 'fullscreen']);

export type WebPaneEvent =
  | { type: 'navigated'; sessionId: string; url: string; title: string; canGoBack: boolean }
  | { type: 'document'; sessionId: string; documentId: string; host: string; origin: string }
  | { type: 'tools'; sessionId: string; documentId: string; tools: unknown }
  | { type: 'documentGone'; sessionId: string; documentId: string }
  | { type: 'loaded'; sessionId: string; documentId: string }
  | { type: 'mcpServer'; sessionId: string; documentId: string; url: string; title: string }
  | { type: 'loading'; sessionId: string; loading: boolean }
  | { type: 'closed'; sessionId: string }
  | { type: 'observed'; sessionId: string; action: ObservedAction }
  | { type: 'userActed'; sessionId: string; kind: PaneInputKind; url: string; at: number }
  | {
      type: 'agentRequest';
      sessionId: string;
      documentId: string;
      requestId: string;
      origin: string;
      request: AgentRequest;
    }
  | { type: 'agentRequestEnded'; sessionId: string; documentId: string };

// What the user did in the pane with their own hands: on the page itself, or
// with the toolbar's address field, back, forward and reload.
export type PaneInputKind =
  'click' | 'type' | 'scroll' | 'touch' | 'address' | 'back' | 'forward' | 'reload';

// What a page in the pane asked window.agent, after main checked it.
export type AgentRequest =
  | { kind: 'list' }
  | { kind: 'request'; scopes: string[]; reason: string }
  | { kind: 'mcp.register'; url: string; title: string; tools: string[] | null }
  | { kind: 'mcp.unregister'; serverId: string }
  | { kind: 'lm.availability' }
  | { kind: 'lm.create'; initialPrompts: PromptMessage[] }
  | { kind: 'lm.prompt' | 'lm.append'; sessionId: string; messages: PromptMessage[] }
  | { kind: 'lm.clone' | 'lm.destroy'; sessionId: string };

export interface PromptMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

// What main hands back to the page's shim: the chat's answer, or an error in
// Harbor's { code, message } shape.
export type AgentReply = { ok: unknown } | { error: { code: string; message: string } };

const AGENT_REQUEST_TIMEOUT_MS = 5 * 60_000;
const MAX_AGENT_SCOPES = 20;
const MAX_AGENT_SCOPE_CHARS = 64;
const MAX_AGENT_REASON_CHARS = 300;
const MAX_REGISTERED_TOOLS = 64;
const MAX_TOOL_NAME_CHARS = 128;
const MAX_SERVER_TITLE_CHARS = 200;
// A page's LanguageModel call: what one request may carry to the chat. The
// session's whole history is bounded again where it's kept (acp/pagePrompts.ts).
const MAX_PROMPT_MESSAGES = 64;
const MAX_PROMPT_CHARS = 32_000;
const MAX_PROMPT_SESSION_ID_CHARS = 64;
const TOO_LARGE = 'too-large';
// Each waiting request holds a timer and a message to the chat, so a page
// can't pile up more than this many (permissions.list() in a loop, say).
const MAX_PENDING_AGENT_REQUESTS = 16;
// Direction overrides and invisible characters could make the site's reason
// read differently in the prompt than what it says.
const HIDDEN_FORMATTING = /[\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/g;

interface PendingAgentRequest {
  documentId: string;
  kind: AgentRequest['kind'];
  settle: (reply: AgentReply) => void;
}

// The chat answers with a value or a refusal, and a refusal must reach the page
// as an error rather than a value it could mistake for success.
function asAgentReply(answer: unknown): AgentReply {
  if (typeof answer === 'object' && answer !== null) {
    if ('ok' in answer) return { ok: answer.ok };
    if ('error' in answer) {
      const { error } = answer;
      if (
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        'message' in error &&
        typeof error.code === 'string' &&
        typeof error.message === 'string'
      ) {
        return { error: { code: error.code, message: error.message } };
      }
    }
  }
  return { error: { code: 'ERR_NOT_AVAILABLE', message: 'No answer from the chat.' } };
}

// The page's world can call the bridge with anything, so nothing it sends is
// trusted: only known kinds, a bounded list of short scope names, and a reason
// clamped to what the prompt shows. The site's origin never comes from here.
export function parseAgentRequest(
  kind: unknown,
  payload: unknown
): (AgentRequest & { transport?: string }) | null | typeof TOO_LARGE {
  if (kind === 'list') return { kind: 'list' };
  if (kind === 'lm.availability') return { kind: 'lm.availability' };
  if (typeof payload !== 'object' || payload === null) return null;
  if (typeof kind === 'string' && kind.startsWith('lm.')) return parsePromptRequest(kind, payload);
  if (kind === 'mcp.register') return parseRegister(payload);
  if (kind === 'mcp.unregister') {
    const { serverId } = payload as { serverId?: unknown };
    if (typeof serverId !== 'string' || serverId.length > MAX_SERVER_TITLE_CHARS) return null;
    return { kind: 'mcp.unregister', serverId };
  }
  if (kind !== 'request') return null;
  const { scopes, reason } = payload as { scopes?: unknown; reason?: unknown };
  if (!Array.isArray(scopes) || scopes.length > MAX_AGENT_SCOPES) return null;
  if (!scopes.every((s) => typeof s === 'string' && s.length <= MAX_AGENT_SCOPE_CHARS)) return null;
  if (reason !== undefined && typeof reason !== 'string') return null;
  return {
    kind: 'request',
    scopes: [...new Set(scopes as string[])],
    reason: (reason ?? '').replace(HIDDEN_FORMATTING, '').slice(0, MAX_AGENT_REASON_CHARS),
  };
}

// Only text messages in the Prompt API's roles. The shim has already turned
// content parts into a string and checked where a system message may go; this
// is checked again because the page's world can call the bridge directly.
function parsePromptMessages(
  list: unknown,
  allowed: (message: PromptMessage, index: number, all: PromptMessage[]) => boolean
): PromptMessage[] | null | typeof TOO_LARGE {
  if (!Array.isArray(list)) return null;
  if (list.length > MAX_PROMPT_MESSAGES) return TOO_LARGE;
  const messages: PromptMessage[] = [];
  let chars = 0;
  for (const item of list) {
    if (typeof item !== 'object' || item === null) return null;
    const { role, content } = item as Record<string, unknown>;
    if (role !== 'system' && role !== 'user' && role !== 'assistant') return null;
    if (typeof content !== 'string') return null;
    chars += content.length;
    messages.push({ role, content });
  }
  if (chars > MAX_PROMPT_CHARS) return TOO_LARGE;
  return messages.every(allowed) ? messages : null;
}

function parsePromptRequest(kind: string, payload: object): AgentRequest | null | typeof TOO_LARGE {
  const { sessionId, initialPrompts, messages } = payload as Record<string, unknown>;
  if (kind === 'lm.create') {
    const parsed = parsePromptMessages(initialPrompts, (m, i) => m.role !== 'system' || i === 0);
    return typeof parsed === 'string' || parsed === null
      ? parsed
      : { kind: 'lm.create', initialPrompts: parsed };
  }
  if (
    typeof sessionId !== 'string' ||
    sessionId.length === 0 ||
    sessionId.length > MAX_PROMPT_SESSION_ID_CHARS
  ) {
    return null;
  }
  if (kind === 'lm.clone' || kind === 'lm.destroy') return { kind, sessionId };
  if (kind !== 'lm.prompt' && kind !== 'lm.append') return null;
  const parsed = parsePromptMessages(
    messages,
    (m, i, all) =>
      m.role !== 'system' && (kind === 'lm.append' || i < all.length - 1 || m.role === 'user')
  );
  if (typeof parsed === 'string' || parsed === null) return parsed;
  if (parsed.length === 0) return null;
  return { kind, sessionId, messages: parsed };
}

function parseRegister(payload: object): (AgentRequest & { transport: string }) | null {
  const { url, name, tools, transport } = payload as Record<string, unknown>;
  if (typeof url !== 'string' || url.length > 2048) return null;
  if (name !== undefined && typeof name !== 'string') return null;
  if (transport !== undefined && typeof transport !== 'string') return null;
  let names: string[] | null = null;
  if (tools !== undefined) {
    if (!Array.isArray(tools) || tools.length > MAX_REGISTERED_TOOLS) return null;
    if (
      !tools.every((t) => typeof t === 'string' && t.length > 0 && t.length <= MAX_TOOL_NAME_CHARS)
    ) {
      return null;
    }
    names = [...new Set(tools as string[])];
  }
  return {
    kind: 'mcp.register',
    url,
    title: (name ?? '').replace(HIDDEN_FORMATTING, '').slice(0, MAX_SERVER_TITLE_CHARS),
    tools: names,
    transport: transport ?? '',
  };
}

export interface WebPageReading {
  url: string;
  title: string;
  text: string;
  selection: string;
}

export interface WebPaneToolResult {
  text: string;
  structuredContent?: Record<string, unknown>;
  isError: boolean;
}

interface Pane {
  page: WebContents;
  owner: WebContents;
  sessionId: string;
  documentId: string | null;
  // HTTP status of the last main-frame document, e.g. 404 for a guessed URL.
  httpStatus?: number;
  pendingCalls: Map<string, (result: WebPaneToolResult) => void>;
  inspect: InspectState;
  // How many agent-driven calls are in flight right now, plus a grace window
  // after the last one ends: navigations it caused can settle late.
  agentActingCount: number;
  // Only while the agent's act is sending input through the page's debugger:
  // input seen then is the agent's. Narrower than agentActingCount, which also
  // covers loads, so the user's own input during an agent's open still counts.
  agentInputCount: number;
  lastUserActed: { kind: PaneInputKind; url: string; at: number } | null;
  agentActingGraceTimer: ReturnType<typeof setTimeout> | null;
  // So the same URL reported twice in a row (e.g. did-navigate-in-page right
  // after did-navigate) doesn't produce two observed 'navigate' actions; a
  // real repeat visit later still counts (see NAVIGATE_DEDUPE_MS).
  lastObservedNavigateUrl: string | null;
  lastObservedNavigateAt: number | null;
  // Until then, navigations are the app's own (a chat's page restored after a
  // restart, a tool's site for the user's run) and aren't recorded as anyone's
  // browsing.
  appLoadingUntil: number;
  observedWindowStart: number;
  observedWindowCount: number;
  // Page tool calls whose agent-acting attribution hasn't ended yet, keyed by
  // callId: on result, on cancel, or after PAGE_TOOL_ACTING_CAP_MS, whichever
  // comes first (see endPageToolActing).
  pageToolActingEnders: Map<string, () => void>;
  agentRequests: Map<string, PendingAgentRequest>;
}

// Reading runs in its own isolated world, so a page's scripts can't replace
// the DOM getters it uses. The text itself is still whatever the page shows.
const READ_WORLD_ID = 1013;
const readPageScript = (limit: number) => `(() => {
  const text = document.body ? document.body.innerText : '';
  const selection = String(window.getSelection() ?? '');
  return {
    url: location.href,
    title: document.title,
    text: text.slice(0, ${limit + 1}),
    selection: selection.slice(0, ${limit + 1}),
  };
})()`;

const panes = new Map<string, Pane>();
const panesByPageId = new Map<number, Pane>();
// Guests that attached with the settings main pinned, and aren't a pane yet.
const pinnedGuests = new Set<number>();
let sessionConfigured = false;

// An address the agent opens that turns out not to exist. Guessed addresses
// often don't, and the user would see a stream of error pages flash past.
// A 403, 429 or 5xx can be a bot check or an outage the user needs to see.
const UNSHOWN_AGENT_STATUSES = new Set([404, 410]);

// Pages the agent is opening right now, by page id; a missing page stops
// the load before it commits and is recorded here.
const agentOpens = new Map<number, { status?: number; url?: string }>();

const paneKey = (owner: WebContents, sessionId: string) => `${owner.id}:${sessionId}`;

export function isWebUrl(url: string): boolean {
  try {
    const { protocol } = new URL(url);
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
}

function configureSession(): void {
  if (sessionConfigured) return;
  sessionConfigured = true;
  const webSession = session.fromPartition(PARTITION);
  // Some sites refuse a browser that names Electron (Target's sign-in answers
  // 401 at the email step). The pane still names itself as Skink.
  webSession.setUserAgent(webSession.getUserAgent().replace(/ Electron\/\S+/, ''));
  webSession.setPermissionRequestHandler((_contents, permission, callback) => {
    callback(ALLOWED_PERMISSIONS.has(permission));
  });
  webSession.setPermissionCheckHandler((_contents, permission) =>
    ALLOWED_PERMISSIONS.has(permission)
  );
  // goose's own renderer holds the <webview>, and its API can load a URL
  // without any navigation event main sees. Local files stay out of reach of
  // the page's profile however the load starts.
  webSession.protocol.handle('file', () => new Response(null, { status: 403 }));
  // Stopping the page before refusing the response matters: a refused
  // response alone commits a blank error page in place of the one shown.
  webSession.webRequest.onHeadersReceived((details, callback) => {
    const open = agentOpens.get(details.webContentsId ?? -1);
    if (
      !open ||
      details.resourceType !== 'mainFrame' ||
      !UNSHOWN_AGENT_STATUSES.has(details.statusCode)
    ) {
      callback({});
      return;
    }
    open.status = details.statusCode;
    open.url = details.url;
    panesByPageId.get(details.webContentsId!)?.page.stop();
    callback({ cancel: true });
  });
}

const isPaneUrl = (url: string) => url === 'about:blank' || isWebUrl(url);

// Only web pages are stops on Back and Forward. The <webview> starts on
// about:blank, and a non-web address that commits anyway keeps its own entry
// before main forces the guest to about:blank; going back to any of them
// shows an empty pane. Electron won't remove the active entry, so one being
// shown stays until something else becomes active, and is dropped then.
function pruneNonWebHistory(page: WebContents): void {
  const history = page.navigationHistory;
  for (let i = history.length() - 1; i >= 0; i--) {
    if (i === history.getActiveIndex()) continue;
    if (!isWebUrl(history.getEntryAtIndex(i)?.url ?? '')) history.removeEntryAtIndex(i);
  }
}

function emit(pane: Pane, event: WebPaneEvent): void {
  if (!pane.owner.isDestroyed()) {
    pane.owner.send('web-pane:event', event);
  }
}

function emitNavigated(pane: Pane): void {
  const page = pane.page;
  emit(pane, {
    type: 'navigated',
    sessionId: pane.sessionId,
    url: page.getURL(),
    title: page.getTitle(),
    canGoBack: page.navigationHistory.canGoBack(),
  });
}

// Anything that happens while an agent-driven call is in flight, or within
// this long after the last one ends, is the agent's; everything else is the
// user's. Agent input can be a trusted event too (acting goes through the
// pane's real debugger), so isTrusted can't tell them apart; this window is
// what does.
const AGENT_GRACE_MS = 1500;

function beginAgentActing(pane: Pane): void {
  pane.agentActingCount++;
  if (pane.agentActingGraceTimer) {
    clearTimeout(pane.agentActingGraceTimer);
    pane.agentActingGraceTimer = null;
  }
}

function endAgentActing(pane: Pane): void {
  pane.agentActingCount = Math.max(0, pane.agentActingCount - 1);
  if (pane.agentActingCount === 0) {
    if (pane.agentActingGraceTimer) clearTimeout(pane.agentActingGraceTimer);
    pane.agentActingGraceTimer = setTimeout(() => {
      pane.agentActingGraceTimer = null;
    }, AGENT_GRACE_MS);
  }
}

function isAgentActing(pane: Pane): boolean {
  return pane.agentActingCount > 0 || pane.agentActingGraceTimer !== null;
}

function observedBy(pane: Pane): 'user' | 'agent' {
  return isAgentActing(pane) ? 'agent' : 'user';
}

// Not the agent's, so the user's own input meanwhile is still theirs.
async function asAppLoading<T>(pane: Pane, run: () => Promise<T>): Promise<T> {
  pane.appLoadingUntil = Infinity;
  try {
    return await run();
  } finally {
    pane.appLoadingUntil = Date.now() + AGENT_GRACE_MS;
  }
}

async function withAgentActing<T>(pane: Pane, run: () => Promise<T>): Promise<T> {
  beginAgentActing(pane);
  try {
    return await run();
  } finally {
    endAgentActing(pane);
  }
}

/** The address of the page in a chat's pane, if there's one. */
export function panePageUrl(owner: WebContents, sessionId: string): string | undefined {
  const page = panes.get(paneKey(owner, sessionId))?.page;
  return page && !page.isDestroyed() ? page.getURL() : undefined;
}

/** The page in a chat's pane, for a reading-only tool to read (siteToolReader.ts). */
export function panePage(owner: WebContents, sessionId: string): WebContents | undefined {
  const page = panes.get(paneKey(owner, sessionId))?.page;
  return page && !page.isDestroyed() ? page : undefined;
}

/**
 * Runs `run` against the page in a chat's pane, counted as the agent's doing,
 * for the agent's own site tools (siteToolsMain.ts). Undefined when there's no pane.
 */
export async function withPanePage<T>(
  owner: WebContents,
  sessionId: string,
  run: (page: WebContents) => Promise<T>
): Promise<T | undefined> {
  const pane = panes.get(paneKey(owner, sessionId));
  if (!pane || pane.page.isDestroyed()) return undefined;
  return withAgentActing(pane, () => run(pane.page));
}

// A page tool call that never resolves must not keep the agent-acting count
// up forever: the attribution ends exactly once, on whichever comes first of
// the page's result, a 'web-pane:cancel-tool' for this callId, or this cap.
// The pendingCalls entry itself is untouched, so the page's eventual result
// (if it ever comes) still resolves the caller's promise.
const PAGE_TOOL_ACTING_CAP_MS = 120_000;

function endPageToolActingOnce(pane: Pane, callId: string): () => void {
  let ended = false;
  const endActing = (): void => {
    if (ended) return;
    ended = true;
    clearTimeout(capTimer);
    pane.pageToolActingEnders.delete(callId);
    endAgentActing(pane);
  };
  const capTimer = setTimeout(endActing, PAGE_TOOL_ACTING_CAP_MS);
  pane.pageToolActingEnders.set(callId, endActing);
  return endActing;
}

// At most 20 observed events per second per pane; the rest are dropped rather
// than queued, since this is a live narration, not a log the user must see
// every entry of.
const OBSERVED_RATE_LIMIT_PER_SECOND = 20;

function allowObserved(pane: Pane, now: number): boolean {
  const windowStart = Math.floor(now / 1000) * 1000;
  if (pane.observedWindowStart !== windowStart) {
    pane.observedWindowStart = windowStart;
    pane.observedWindowCount = 0;
  }
  if (pane.observedWindowCount >= OBSERVED_RATE_LIMIT_PER_SECOND) return false;
  pane.observedWindowCount++;
  return true;
}

const USER_INPUT_KINDS: Record<string, PaneInputKind> = {
  mouseDown: 'click',
  rawKeyDown: 'type',
  keyDown: 'type',
  char: 'type',
  mouseWheel: 'scroll',
  gestureScrollBegin: 'scroll',
  touchStart: 'touch',
};

// A scroll or a run of keys is many events; the renderer needs to hear once
// that the user is at the pane, and again when it's a new kind of thing, a new
// page, or after a pause, so what the agent is told stays current.
const USER_ACTED_REPEAT_MS = 1000;

function emitUserActed(pane: Pane, kind: PaneInputKind, rawUrl = pane.page.getURL()): void {
  const now = Date.now();
  const url = originAndPathOf(rawUrl);
  const last = pane.lastUserActed;
  if (last && last.kind === kind && last.url === url && now - last.at < USER_ACTED_REPEAT_MS) {
    return;
  }
  pane.lastUserActed = { kind, url, at: now };
  emit(pane, { type: 'userActed', sessionId: pane.sessionId, kind, url, at: now });
}

function emitObserved(pane: Pane, action: ObservedAction): void {
  if (!allowObserved(pane, action.at)) return;
  emit(pane, { type: 'observed', sessionId: pane.sessionId, action });
}

// A page's own URL never carries a secret into what's recorded: only its
// origin and path are kept, so a GET form's field values (already captured,
// unredacted, by the 'submit' action itself) never ride along in the next
// page's address, and no userinfo (user:pass@host) survives either.
function originAndPathOf(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return url;
  }
}

// Until a page's <title> loads, Chromium reports its address as the title,
// query string and all, so a secret a GET form put in the URL would reach the
// record through the title. Remove the address's query, fragment and userinfo
// wherever they appear in the title.
function titleWithoutAddressSecrets(title: string, url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return title;
  }
  let safe = title;
  const userinfo = parsed.username
    ? `${parsed.username}${parsed.password ? `:${parsed.password}` : ''}@`
    : '';
  for (const part of [parsed.search, parsed.hash, userinfo]) {
    if (part.length > 1) safe = safe.split(part).join('');
  }
  return safe;
}

// did-navigate and did-navigate-in-page can both fire for one real
// navigation a moment apart; a real repeat visit to the same URL, done
// deliberately, is this far apart or more.
const NAVIGATE_DEDUPE_MS = 1000;

function emitObservedNavigate(pane: Pane): void {
  if (Date.now() < pane.appLoadingUntil) return;
  const page = pane.page;
  const url = page.getURL();
  const now = Date.now();
  if (
    url === pane.lastObservedNavigateUrl &&
    pane.lastObservedNavigateAt !== null &&
    now - pane.lastObservedNavigateAt < NAVIGATE_DEDUPE_MS
  ) {
    return;
  }
  pane.lastObservedNavigateUrl = url;
  pane.lastObservedNavigateAt = now;
  emitObserved(pane, {
    kind: 'navigate',
    by: observedBy(pane),
    at: now,
    url: originAndPathOf(url),
    title: titleWithoutAddressSecrets(page.getTitle(), url),
  });
}

function failPendingCalls(pane: Pane, text: string): void {
  for (const resolve of pane.pendingCalls.values()) {
    resolve({ text, isError: true });
  }
  pane.pendingCalls.clear();
  for (const pending of [...pane.agentRequests.values()]) {
    pending.settle({ error: { code: 'ERR_NOT_AVAILABLE', message: text } });
  }
}

function destroyPane(pane: Pane): void {
  const key = paneKey(pane.owner, pane.sessionId);
  if (panes.get(key) !== pane) return;
  panes.delete(key);
  panesByPageId.delete(pane.page.id);
  failPendingCalls(pane, 'The web pane was closed.');
  if (pane.agentActingGraceTimer) clearTimeout(pane.agentActingGraceTimer);
  for (const endActing of pane.pageToolActingEnders.values()) endActing();
  pane.pageToolActingEnders.clear();
  disposeInspect(pane.inspect);
  // The renderer removes the <webview> on this event, which ends the page.
  emit(pane, { type: 'closed', sessionId: pane.sessionId });
}

function pinGuest(webPreferences: WebPreferences): void {
  for (const key of Object.keys(webPreferences)) {
    delete webPreferences[key as keyof WebPreferences];
  }
  Object.assign(webPreferences, {
    partition: PARTITION,
    preload: path.join(__dirname, 'webPanePreload.js'),
    contextIsolation: true,
    sandbox: true,
    nodeIntegration: false,
    nodeIntegrationInSubFrames: false,
    webviewTag: false,
    webSecurity: true,
    autoplayPolicy: 'no-user-gesture-required',
    // A pane can be something you listen to, like narration, while goose sits
    // behind other windows, so the page keeps running as if it were visible.
    backgroundThrottling: false,
  } satisfies WebPreferences);
}

// Keeps a guest's main frame on the web from the moment it attaches.
// will-navigate misses loads started through the <webview>'s own API, which
// goose's renderer holds.
function guardNavigation(guest: WebContents): void {
  guest.on('will-navigate', (event, url) => {
    if (!isWebUrl(url)) event.preventDefault();
  });
  guest.on('did-start-navigation', (details) => {
    if (!details.isMainFrame || details.isSameDocument || isPaneUrl(details.url)) return;
    // Stopping inside this event takes Electron down with it.
    setTimeout(() => guest.isDestroyed() || guest.stop());
  });
  guest.on('did-navigate', (_event, url) => {
    pruneNonWebHistory(guest);
    if (!isPaneUrl(url)) void guest.loadURL('about:blank');
  });
}

// A just-attached <webview> is still loading its own about:blank. Called
// then, loadURL settles when that load stops, before the real page commits,
// so the open would report about:blank. Wait for it, but not forever.
const INITIAL_LOAD_WAIT_MS = 5000;

function afterInitialLoad(page: WebContents): Promise<void> {
  if (!page.isLoading() || !['', 'about:blank'].includes(page.getURL())) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      page.off('did-stop-loading', done);
      resolve();
    };
    const timer = setTimeout(done, INITIAL_LOAD_WAIT_MS);
    page.on('did-stop-loading', done);
  });
}

// Electron's loadURL rejects with ERR_ABORTED the moment another main-frame
// navigation starts before the load finishes, as when a page redirects in
// script while it loads (Google's search does). The pane goes on to that page,
// so wait for it to land rather than report a failed open. An abort with no
// navigation after it (a download, say) is still an error, and so is a
// replacement that fails: Chromium then shows its error page with no
// did-navigate, so the pane's status would still be the page it left.
const REPLACING_LOAD_WAIT_MS = 30_000;
const ERR_ABORTED = -3;

async function loadPage(page: WebContents, url: string): Promise<void> {
  let navigationsStarted = 0;
  let failure: Error | null = null;
  const countStart = (details: { isMainFrame: boolean; isSameDocument: boolean }) => {
    if (details.isMainFrame && !details.isSameDocument) navigationsStarted++;
  };
  const noteFailure = (
    _event: unknown,
    errno: number,
    code: string,
    failedUrl: string,
    isMainFrame: boolean
  ) => {
    if (!isMainFrame || errno === ERR_ABORTED) return;
    failure = Object.assign(new Error(`${code} (${errno}) loading '${failedUrl}'`), {
      code,
      errno,
      url: failedUrl,
    });
  };
  page.on('did-start-navigation', countStart);
  page.on('did-fail-load', noteFailure);
  try {
    await page.loadURL(url);
  } catch (error) {
    if ((error as { code?: unknown }).code !== 'ERR_ABORTED' || navigationsStarted < 2) {
      throw error;
    }
    await stoppedLoading(page, REPLACING_LOAD_WAIT_MS);
    if (failure) throw failure;
  } finally {
    page.off('did-start-navigation', countStart);
    page.off('did-fail-load', noteFailure);
  }
}

function stoppedLoading(page: WebContents, timeoutMs: number): Promise<void> {
  if (page.isDestroyed() || !page.isLoading()) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      page.off('did-stop-loading', done);
      page.off('destroyed', done);
      resolve();
    };
    const timer = setTimeout(done, timeoutMs);
    page.on('did-stop-loading', done);
    page.on('destroyed', done);
  });
}

// The renderer names the guest it placed; main takes it only if it attached
// with pinned settings, belongs to that renderer and isn't already a pane.
function adoptGuest(owner: WebContents, guestId: number): WebContents {
  const guest = Number.isInteger(guestId) ? webContents.fromId(guestId) : undefined;
  if (!guest || !pinnedGuests.has(guestId) || guest.hostWebContents !== owner) {
    throw new Error('The web pane is not ready');
  }
  pinnedGuests.delete(guestId);
  return guest;
}

function createPane(owner: WebContents, sessionId: string, page: WebContents): Pane {
  const pane: Pane = {
    page,
    owner,
    sessionId,
    documentId: null,
    pendingCalls: new Map(),
    inspect: newInspectState(),
    agentActingCount: 0,
    agentInputCount: 0,
    lastUserActed: null,
    agentActingGraceTimer: null,
    lastObservedNavigateUrl: null,
    lastObservedNavigateAt: null,
    appLoadingUntil: 0,
    observedWindowStart: 0,
    observedWindowCount: 0,
    pageToolActingEnders: new Map(),
    agentRequests: new Map(),
  };
  panes.set(paneKey(owner, sessionId), pane);
  panesByPageId.set(page.id, pane);

  // Popups and target=_blank links load in the pane itself.
  page.setWindowOpenHandler(({ url }) => {
    if (isWebUrl(url)) {
      void page.loadURL(url);
    }
    return { action: 'deny' };
  });
  page.on('did-start-navigation', (details) => {
    if (details.isMainFrame && !details.isSameDocument) {
      forgetRefs(pane.inspect);
      void clearHighlight(pane.page, pane.inspect);
    }
  });
  // The page started this navigation (a link, a form, a script), not the
  // agent's loadURL, so what it lands on is shown even mid-open.
  page.on('will-navigate', () => agentOpens.delete(page.id));
  page.on('did-navigate', (_event, url, httpResponseCode) => {
    if (!isPaneUrl(url)) return;
    forgetRefs(pane.inspect);
    pane.httpStatus = httpResponseCode > 0 ? httpResponseCode : undefined;
    emitNavigated(pane);
    emitObservedNavigate(pane);
  });
  page.on('did-navigate-in-page', (_event, _url, isMainFrame) => {
    if (isMainFrame) {
      void clearHighlight(pane.page, pane.inspect);
      emitNavigated(pane);
      emitObservedNavigate(pane);
    }
  });
  page.on('page-title-updated', () => emitNavigated(pane));
  page.on('input-event', (_event, input) => {
    const kind = USER_INPUT_KINDS[input.type];
    if (!kind || pane.agentInputCount !== 0) return;
    emitUserActed(pane, kind);
    // The user moved on from what the agent pointed at.
    void clearHighlight(pane.page, pane.inspect);
  });
  page.on('did-start-loading', () =>
    emit(pane, { type: 'loading', sessionId: pane.sessionId, loading: true })
  );
  page.on('did-stop-loading', () =>
    emit(pane, { type: 'loading', sessionId: pane.sessionId, loading: false })
  );
  page.on('render-process-gone', () => {
    emit(pane, { type: 'loading', sessionId: pane.sessionId, loading: false });
    forgetRefs(pane.inspect);
    failPendingCalls(pane, 'The page crashed.');
    // A crashed page never answers again, so its tools go now rather than
    // when the next document replaces it.
    const documentId = pane.documentId;
    pane.documentId = null;
    if (documentId) emit(pane, { type: 'documentGone', sessionId: pane.sessionId, documentId });
  });
  page.once('destroyed', () => destroyPane(pane));
  owner.once('destroyed', () => destroyPane(pane));
  return pane;
}

function paneFor(event: IpcMainEvent | IpcMainInvokeEvent, sessionId: string) {
  return panes.get(paneKey(event.sender, sessionId));
}

export function registerWebPaneIpc(): void {
  app.on('web-contents-created', (_event, contents) => {
    contents.on('will-attach-webview', (attach, webPreferences, params) => {
      if (params.src !== 'about:blank' || params.partition !== PARTITION) {
        attach.preventDefault();
        return;
      }
      configureSession();
      pinGuest(webPreferences);
    });
    contents.on('did-attach-webview', (_attach, guest) => {
      guardNavigation(guest);
      pinnedGuests.add(guest.id);
      const id = guest.id;
      guest.once('destroyed', () => pinnedGuests.delete(id));
    });
  });

  const paneToLoad = async (
    event: IpcMainInvokeEvent,
    sessionId: string,
    guestId: number,
    url: string
  ): Promise<Pane> => {
    if (!isWebUrl(url)) {
      throw new Error('Only http and https URLs can be opened in the web pane');
    }
    const pane =
      paneFor(event, sessionId) ??
      createPane(event.sender, sessionId, adoptGuest(event.sender, guestId));
    await afterInitialLoad(pane.page);
    return pane;
  };
  const loaded = (pane: Pane) => ({
    url: pane.page.getURL(),
    title: pane.page.getTitle(),
    status: pane.httpStatus,
  });

  ipcMain.handle(
    'web-pane:open',
    async (event, sessionId: string, guestId: number, url: string, options?: { by?: unknown }) => {
      const pane = await paneToLoad(event, sessionId, guestId, url);
      const open: { status?: number; url?: string } = {};
      agentOpens.set(pane.page.id, open);
      const load = () => loadPage(pane.page, url);
      try {
        await (options?.by === 'app' ? asAppLoading(pane, load) : withAgentActing(pane, load));
      } catch (error) {
        if (open.status === undefined) throw error;
      } finally {
        if (agentOpens.get(pane.page.id) === open) agentOpens.delete(pane.page.id);
      }
      if (open.status !== undefined) {
        return { url: open.url ?? url, title: '', status: open.status, shown: false };
      }
      return loaded(pane);
    }
  );

  // The user's own navigation: the address field, a link in the chat. goose's
  // renderer calls this only from the user's input, never from an agent tool,
  // so what it loads is recorded as the user's.
  ipcMain.handle('web-pane:go', async (event, sessionId: string, guestId: number, url: string) => {
    const pane = await paneToLoad(event, sessionId, guestId, url);
    agentOpens.delete(pane.page.id);
    emitUserActed(pane, 'address', url);
    await loadPage(pane.page, url);
    return loaded(pane);
  });

  ipcMain.handle('web-pane:read', async (event, sessionId: string, limit: number) => {
    const page = paneFor(event, sessionId)?.page;
    if (!page) return null;
    const result = await page.executeJavaScriptInIsolatedWorld(READ_WORLD_ID, [
      { code: readPageScript(Math.max(0, Math.floor(limit))) },
    ]);
    // URL and title come from the same document as the text, so a navigation
    // landing mid-read can't pair one page's address with another's words.
    return {
      url: typeof result?.url === 'string' ? result.url : page.getURL(),
      title: typeof result?.title === 'string' ? result.title : page.getTitle(),
      text: typeof result?.text === 'string' ? result.text : '',
      selection: typeof result?.selection === 'string' ? result.selection : '',
    };
  });

  // The text of the page's navigation landmarks, which tells a word the site
  // uses from one only the user said (acp/agentMaps.ts).
  // Only a yes or no about the pane's own cookies for a web origin; the
  // cookies themselves never leave main.
  ipcMain.handle('web-pane:signed-in', async (_event, origin: unknown) => {
    if (typeof origin !== 'string') return false;
    let url: URL;
    try {
      url = new URL(origin);
    } catch {
      return false;
    }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return false;
    const cookies = await session.fromPartition(PARTITION).cookies.get({ url: url.origin });
    return looksSignedIn(
      cookies.map((c) => ({ name: c.name, httpOnly: !!c.httpOnly, secure: !!c.secure }))
    );
  });

  ipcMain.handle('web-pane:navigation', async (event, sessionId: string) => {
    const page = paneFor(event, sessionId)?.page;
    if (!page) return null;
    const result = await page.executeJavaScriptInIsolatedWorld(READ_WORLD_ID, [
      { code: NAVIGATION_SCRIPT },
    ]);
    return {
      url: typeof result?.url === 'string' ? result.url : page.getURL(),
      text: typeof result?.text === 'string' ? result.text.slice(0, MAX_NAVIGATION_CHARS) : '',
    };
  });

  ipcMain.handle(
    'web-pane:snapshot',
    async (event, sessionId: string, limit: number): Promise<WebPaneSnapshot | null> => {
      const pane = paneFor(event, sessionId);
      if (!pane) return null;
      const cap = Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : 0;
      return snapshotPage(pane.page, pane.inspect, cap);
    }
  );

  ipcMain.handle(
    'web-pane:point',
    async (
      event,
      sessionId: string,
      target: unknown,
      origin: string
    ): Promise<PassageResult | null> => {
      const pane = paneFor(event, sessionId);
      if (!pane) return null;
      const { ref, text } = (target ?? {}) as { ref?: unknown; text?: unknown };
      let result: PassageResult;
      if (typeof text === 'string' && text) {
        result = await pointAtPassage(pane.page, pane.inspect, text, String(origin));
      } else if (typeof ref === 'string' && ref) {
        result = await pointAt(pane.page, pane.inspect, ref, String(origin));
      } else {
        return { ok: false, reason: 'stale' };
      }
      if (!result.ok && result.reason === 'failed') {
        log.error(`webpane_point failed inside Skink: ${result.error}`);
        return { ok: false, reason: 'failed' };
      }
      return result;
    }
  );

  ipcMain.handle(
    'web-pane:targets',
    async (
      event,
      sessionId: string,
      refs: unknown
    ): Promise<Array<DescribedTarget | null> | null> => {
      const pane = paneFor(event, sessionId);
      if (!pane || !Array.isArray(refs)) return null;
      return describeRefs(pane.page, pane.inspect, refs.map(String));
    }
  );

  ipcMain.handle(
    'web-pane:act',
    async (
      event,
      sessionId: string,
      origin: string,
      request: unknown
    ): Promise<ActResult | null> => {
      const pane = paneFor(event, sessionId);
      const parsed = asActRequest(request);
      if (!pane || !parsed) return null;
      const result = await withAgentActing(pane, async () => {
        pane.agentInputCount++;
        try {
          return await actOn(pane.page, pane.inspect, parsed, String(origin));
        } finally {
          pane.agentInputCount--;
        }
      });
      if (!result.ok && result.reason === 'failed') {
        log.error(`webpane_act: a ${parsed.do} failed inside Skink: ${result.error}`);
        return { ok: false, reason: 'failed' };
      }
      return result;
    }
  );

  ipcMain.handle('web-pane:close', (event, sessionId: string) => {
    const pane = paneFor(event, sessionId);
    if (pane) destroyPane(pane);
  });

  ipcMain.handle(
    'web-pane:navigate',
    (event, sessionId: string, action: 'back' | 'forward' | 'reload') => {
      const pane = paneFor(event, sessionId);
      if (!pane) return;
      const page = pane.page;
      emitUserActed(pane, action === 'back' || action === 'forward' ? action : 'reload');
      if (action === 'back') page.navigationHistory.goBack();
      else if (action === 'forward') page.navigationHistory.goForward();
      else page.reload();
    }
  );

  ipcMain.handle(
    'web-pane:call-tool',
    (
      event,
      sessionId: string,
      documentId: string,
      callId: string,
      name: string,
      args: Record<string, unknown>
    ): Promise<WebPaneToolResult> => {
      const pane = paneFor(event, sessionId);
      if (!pane || pane.documentId !== documentId) {
        return Promise.resolve({
          text: 'The page that registered this tool is no longer open.',
          isError: true,
        });
      }
      beginAgentActing(pane);
      const endActing = endPageToolActingOnce(pane, callId);
      return new Promise((resolve) => {
        pane.pendingCalls.set(callId, (result) => {
          endActing();
          resolve(result);
        });
        pane.page.send('web-pane-page:call', { callId, name, args });
      });
    }
  );

  ipcMain.handle('web-pane:cancel-tool', (event, sessionId: string, callId: string) => {
    const pane = paneFor(event, sessionId);
    pane?.pageToolActingEnders.get(callId)?.();
    pane?.page.send('web-pane-page:cancel', { callId });
  });

  // From the page's preload. A new document id means the previous document and
  // its tools are gone, so calls still waiting on it fail.
  ipcMain.on('web-pane-page:document', (event, documentId: string, host: string) => {
    const pane = panesByPageId.get(event.sender.id);
    if (!pane) return;
    failPendingCalls(pane, 'The page navigated away before answering.');
    pane.documentId = documentId;
    // The origin comes from the page's committed URL, not from the page or a
    // later navigation event, so a grant can't be judged against another site.
    let origin: string;
    try {
      origin = new URL(event.sender.getURL()).origin;
    } catch {
      return;
    }
    emit(pane, { type: 'document', sessionId: pane.sessionId, documentId, host, origin });
  });

  ipcMain.on('web-pane-page:sync', (event, documentId: string, tools: unknown) => {
    const pane = panesByPageId.get(event.sender.id);
    if (!pane || pane.documentId !== documentId) return;
    emit(pane, { type: 'tools', sessionId: pane.sessionId, documentId, tools });
  });

  ipcMain.on('web-pane-page:loaded', (event, documentId: string) => {
    const pane = panesByPageId.get(event.sender.id);
    if (!pane || pane.documentId !== documentId) return;
    emit(pane, { type: 'loaded', sessionId: pane.sessionId, documentId });
  });

  // Only a server on the page's own origin, reached over streamable HTTP: a page
  // can't point the agent at another site.
  ipcMain.on(
    'web-pane-page:mcp-server',
    (event, documentId: string, link: { url: unknown; title: unknown; transport: unknown }) => {
      const pane = panesByPageId.get(event.sender.id);
      if (!pane || pane.documentId !== documentId) return;
      if (typeof link.url !== 'string' || !isWebUrl(link.url)) return;
      if (link.transport !== '' && link.transport !== 'streamable-http') return;
      if (new URL(link.url).origin !== new URL(event.sender.getURL()).origin) return;
      emit(pane, {
        type: 'mcpServer',
        sessionId: pane.sessionId,
        documentId,
        url: link.url,
        title: typeof link.title === 'string' ? link.title.slice(0, 200) : '',
      });
    }
  );

  // What the user or agent did on the page: a submit, a choice or a click the
  // preload's capture-phase listeners saw. The preload already resolved
  // labels and redacted secret values; this re-clamps everything and never
  // trusts a kind it doesn't know, since a compromised page world could send
  // anything here.
  ipcMain.on('web-pane-page:observed', (event, documentId: string, raw: unknown) => {
    const pane = panesByPageId.get(event.sender.id);
    if (!pane || pane.documentId !== documentId) return;
    const payload = sanitizeIncomingPayload(raw);
    if (!payload) return;
    const page = pane.page;
    emitObserved(pane, {
      kind: payload.kind,
      by: observedBy(pane),
      at: Date.now(),
      url: originAndPathOf(page.getURL()),
      title: titleWithoutAddressSecrets(page.getTitle(), page.getURL()),
      label: payload.label,
      fields: payload.fields,
      ...(payload.role ? { role: payload.role } : {}),
      ...(payload.submitter ? { submitter: payload.submitter } : {}),
    });
  });

  // window.agent, from the page's preload. Main names the site by the page's
  // committed URL and asks the chat that owns the pane; only that chat's answer
  // goes back. A page waits for one permission question at a time.
  ipcMain.handle(
    'web-pane-page:agent',
    (event, documentId: unknown, kind: unknown, payload: unknown): Promise<AgentReply> => {
      const pane = panesByPageId.get(event.sender.id);
      if (!pane || typeof documentId !== 'string' || pane.documentId !== documentId) {
        return Promise.resolve({
          error: { code: 'ERR_NOT_AVAILABLE', message: 'This page is no longer in the pane.' },
        });
      }
      const parsed = parseAgentRequest(kind, payload);
      if (parsed === TOO_LARGE) {
        return Promise.resolve({
          error: { code: 'ERR_QUOTA_EXCEEDED', message: 'This prompt is too large to send.' },
        });
      }
      if (!parsed) {
        return Promise.resolve({
          error: { code: 'ERR_INVALID_REQUEST', message: 'Malformed window.agent request.' },
        });
      }
      let origin: string;
      try {
        origin = new URL(event.sender.getURL()).origin;
      } catch {
        return Promise.resolve({
          error: { code: 'ERR_NOT_AVAILABLE', message: 'This page has no origin.' },
        });
      }
      // Only a server on the page's own origin, over streamable HTTP, exactly as
      // for <link rel="mcp-server">: a page can't point the agent at another site.
      let request: AgentRequest = parsed;
      if (parsed.kind === 'mcp.register') {
        const { transport, ...register } = parsed as Extract<
          AgentRequest,
          { kind: 'mcp.register' }
        > & {
          transport: string;
        };
        if (
          !isWebUrl(register.url) ||
          new URL(register.url).origin !== origin ||
          (transport !== '' && transport !== 'streamable-http')
        ) {
          return Promise.resolve({
            error: {
              code: 'ERR_PERMISSION_DENIED',
              message: "Only a streamable HTTP server on the page's own origin can be registered.",
            },
          });
        }
        request = register;
      }
      if (pane.agentRequests.size >= MAX_PENDING_AGENT_REQUESTS) {
        return Promise.resolve({
          error: {
            code: 'ERR_TOO_MANY_REQUESTS',
            message: 'Too many window.agent requests from this page are waiting.',
          },
        });
      }
      if (
        request.kind === 'request' &&
        [...pane.agentRequests.values()].some(
          (p) => p.kind === 'request' && p.documentId === documentId
        )
      ) {
        return Promise.resolve({
          error: {
            code: 'ERR_REQUEST_PENDING',
            message: 'A permission request from this page is already waiting for an answer.',
          },
        });
      }
      const requestId = randomUUID();
      return new Promise((resolve) => {
        const timer = setTimeout(() => {
          pending.settle({
            error: { code: 'ERR_TIMEOUT', message: 'No answer to the permission request.' },
          });
          emit(pane, { type: 'agentRequestEnded', sessionId: pane.sessionId, documentId });
        }, AGENT_REQUEST_TIMEOUT_MS);
        const pending: PendingAgentRequest = {
          documentId,
          kind: request.kind,
          settle: (reply) => {
            clearTimeout(timer);
            if (pane.agentRequests.get(requestId) !== pending) return;
            pane.agentRequests.delete(requestId);
            resolve(reply);
          },
        };
        pane.agentRequests.set(requestId, pending);
        emit(pane, {
          type: 'agentRequest',
          sessionId: pane.sessionId,
          documentId,
          requestId,
          origin,
          request,
        });
      });
    }
  );

  ipcMain.handle(
    'web-pane:agent-answer',
    (event, sessionId: string, requestId: string, answer: unknown) => {
      paneFor(event, sessionId)?.agentRequests.get(requestId)?.settle(asAgentReply(answer));
    }
  );

  ipcMain.on('web-pane-page:call-result', (event, callId: string, result: WebPaneToolResult) => {
    const pane = panesByPageId.get(event.sender.id);
    const resolve = pane?.pendingCalls.get(callId);
    if (!pane || !resolve) return;
    pane.pendingCalls.delete(callId);
    resolve(result);
  });
}
