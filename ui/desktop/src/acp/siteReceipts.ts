// Receipts: what each site received from the agent or the user's model,
// recorded where it's handed over (a page tool call, the agent opening a page,
// a call to the site's own MCP server, the answer to a page's own prompt).
// Kept on this machine until the user clears a site.
const RECEIPTS_KEY = 'goose.pages.receipts';
export const MAX_RECEIPTS_PER_SITE = 500;

export type ReceiptKind = 'visit' | 'page' | 'site_server' | 'prompt';

export interface SiteReceipt {
  id: string;
  origin: string;
  sessionId: string;
  at: number;
  kind: ReceiptKind;
  // The tool's own name, as the site knows it.
  tool: string;
  // The name the agent saw, used to match a chat's tool call to its receipt.
  exposedName: string;
  received: Record<string, unknown>;
  // The call failed, possibly before it reached the site.
  failed?: true;
  // This call's arguments matched memory recalled for this chat (see
  // disclosureGuard.ts). Set only for a 'site_server' receipt: a page or
  // fragment tool call carrying recalled memory is refused outright
  // (pagesMcpServer.ts), so it never becomes a receipt at all.
  containsMemory?: true;
  // One of the agent's own site tools: the agent wrote its code.
  madeBy?: 'agent';
  // The user chose to run it, from the pane's toolbar, rather than the agent.
  ranBy?: 'user';
}

export type NewSiteReceipt = Omit<SiteReceipt, 'at'> & { at?: number };

function isReceipt(value: unknown): value is SiteReceipt {
  if (typeof value !== 'object' || value === null) return false;
  const r = value as Record<string, unknown>;
  return (
    typeof r.id === 'string' &&
    typeof r.origin === 'string' &&
    typeof r.sessionId === 'string' &&
    typeof r.at === 'number' &&
    (r.kind === 'visit' || r.kind === 'page' || r.kind === 'site_server' || r.kind === 'prompt') &&
    typeof r.tool === 'string' &&
    typeof r.exposedName === 'string' &&
    typeof r.received === 'object' &&
    r.received !== null &&
    (r.failed === undefined || r.failed === true) &&
    (r.containsMemory === undefined || r.containsMemory === true) &&
    (r.madeBy === undefined || r.madeBy === 'agent') &&
    (r.ranBy === undefined || r.ranBy === 'user')
  );
}

function readStored(): Map<string, SiteReceipt[]> {
  const bySite = new Map<string, SiteReceipt[]>();
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(RECEIPTS_KEY) ?? '{}');
    if (typeof stored !== 'object' || stored === null) return bySite;
    for (const [origin, list] of Object.entries(stored)) {
      if (!Array.isArray(list)) continue;
      const receipts = list.filter(isReceipt).filter((r) => r.origin === origin);
      if (receipts.length > 0) bySite.set(origin, receipts);
    }
  } catch {
    // Unreadable history starts empty rather than blocking the app.
  }
  return bySite;
}

// Newest first per site. Lists are replaced, never mutated, so each is a
// stable useSyncExternalStore snapshot until it changes.
let bySite = readStored();
let origins = [...bySite.keys()].sort();
let byId = new Map<string, SiteReceipt>();
let byCall = new Map<string, SiteReceipt>();
const listeners = new Set<() => void>();
const EMPTY: SiteReceipt[] = [];

// Arguments are matched regardless of key order.
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (typeof value === 'object' && value !== null) {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
      a < b ? -1 : a > b ? 1 : 0
    );
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

function callKey(sessionId: string, exposedName: string, args: unknown): string {
  return `${sessionId}\0${exposedName}\0${canonical(args)}`;
}

function reindex(): void {
  byId = new Map();
  byCall = new Map();
  // Oldest first, so the newest receipt for identical calls wins the index.
  for (const list of bySite.values()) {
    for (let i = list.length - 1; i >= 0; i -= 1) {
      const receipt = list[i];
      byId.set(receipt.id, receipt);
      byCall.set(callKey(receipt.sessionId, receipt.exposedName, receipt.received), receipt);
    }
  }
}
reindex();

function changed(): void {
  origins = [...bySite.keys()].sort();
  reindex();
  try {
    localStorage.setItem(RECEIPTS_KEY, JSON.stringify(Object.fromEntries(bySite)));
  } catch (error) {
    console.error('[siteReceipts] Failed to save the receipt history:', error);
  }
  for (const listener of listeners) listener();
}

export function subscribeToReceipts(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function recordReceipt(input: NewSiteReceipt): void {
  if (byId.has(input.id)) return;
  const receipt: SiteReceipt = { ...input, at: input.at ?? Date.now() };
  const list = [receipt, ...(bySite.get(receipt.origin) ?? [])];
  bySite.set(receipt.origin, list.slice(0, MAX_RECEIPTS_PER_SITE));
  changed();
}

export function receiptOrigins(): string[] {
  return origins;
}

export function receiptsForOrigin(origin: string): SiteReceipt[] {
  return bySite.get(origin) ?? EMPTY;
}

export function clearReceipts(origin: string): void {
  if (bySite.delete(origin)) changed();
}

/**
 * The receipt for a tool call shown in the chat: by its ACP id (site server
 * calls), else by the name the agent called and its exact arguments (page
 * tools and visits, which reach the app under the MCP server's own call id).
 */
export function findReceiptForToolCall(
  sessionId: string,
  toolCallId: string,
  toolName: string,
  args: Record<string, unknown>
): SiteReceipt | undefined {
  const direct = byId.get(toolCallId);
  if (direct?.sessionId === sessionId) return direct;
  const exposedName = toolName.replace(/^pages__/, '');
  return byCall.get(callKey(sessionId, exposedName, args));
}

/** Reads the history back as a restart would. */
export function reloadSiteReceiptsForTests(): void {
  bySite = readStored();
  origins = [...bySite.keys()].sort();
  reindex();
}

export function resetSiteReceiptsForTests(): void {
  bySite = new Map();
  localStorage.removeItem(RECEIPTS_KEY);
  origins = [];
  reindex();
}
