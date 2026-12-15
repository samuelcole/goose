// "Recall never goes to a page": the pure matcher behind that rule, plus the
// tiny renderer-facing IPC bridge that lets the site-server receipt path ask
// the same question without copying recalled text out of the main process
// (see recalledLedger.ts).
//
// Two call sites share this matcher:
// - pagesMcpServer.ts refuses a page or fragment tool call (and webpane_open's
//   URL) whose arguments contain recalled memory text, before the renderer
//   is ever asked to run it.
// - siteServerReceipts.ts flags a completed call to a site's own MCP server
//   (which goose calls directly, so the app only learns of it afterwards)
//   that turns out to have carried recalled text.
//
// Accepted limits of this matcher, deliberately not solved here: a
// paraphrase of a memory isn't literal text and so isn't caught; a recalled
// text split across more than one argument field isn't caught, because each
// string value is matched on its own, never joined with another field's.
// Both are called out in distro/web-panes.md as the remaining risk accepted
// until a Disclose permission exists.

import { noteTyped, typedTexts } from './recalledLedger';

/**
 * Recalled texts shorter than this are skipped entirely: a short fragment
 * ("yes", "Paris") is common enough in ordinary tool arguments that matching
 * it would flag or refuse things that never came from memory.
 */
const MIN_RECALLED_TEXT_LENGTH = 12;

/**
 * Recalled texts at least this long only need a contiguous run of this many
 * normalized characters to match; the rest of a long memory can differ
 * (trimmed, re-ordered elsewhere in the call) and the match still holds.
 * Texts shorter than this must match in full (see MIN_RECALLED_TEXT_LENGTH
 * for the floor below which they're skipped instead).
 */
const MATCH_WINDOW_LENGTH = 32;

/** Unicode NFKC, lowercased, with runs of whitespace collapsed to one space. */
export function normalizeForDisclosureCheck(text: string): string {
  return text.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
}

function looksUrlEncoded(value: string): boolean {
  return /%[0-9A-Fa-f]{2}/.test(value);
}

/** The URL-decoded form of `value`, or null when it doesn't look encoded or fails to decode. */
function tryUrlDecode(value: string): string | null {
  if (!looksUrlEncoded(value)) return null;
  try {
    const decoded = decodeURIComponent(value);
    return decoded !== value ? decoded : null;
  } catch {
    return null;
  }
}

/**
 * Every string value in `value`, walking arrays and plain objects, each
 * alongside its URL-decoded form when it looks URL-encoded. A string passed
 * directly (the receipt-flag IPC's `text`) is itself one such value.
 */
export function collectArgumentStrings(value: unknown): string[] {
  const out: string[] = [];
  const walk = (node: unknown): void => {
    if (typeof node === 'string') {
      out.push(node);
      const decoded = tryUrlDecode(node);
      if (decoded !== null) out.push(decoded);
      return;
    }
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }
    if (node !== null && typeof node === 'object') {
      for (const item of Object.values(node as Record<string, unknown>)) walk(item);
    }
  };
  walk(value);
  return out;
}

/**
 * Whether a normalized recalled text (whole, or any ≥32-char window of it)
 * appears in `haystack`, not counting any part the user typed themselves.
 */
function recalledTextAppearsIn(
  haystack: string,
  normalizedRecalled: string,
  typed: readonly string[]
): boolean {
  const disclosed = (part: string) =>
    haystack.includes(part) && !typed.some((text) => text.includes(part));
  if (normalizedRecalled.length < MATCH_WINDOW_LENGTH) {
    return disclosed(normalizedRecalled);
  }
  for (let start = 0; start + MATCH_WINDOW_LENGTH <= normalizedRecalled.length; start += 1) {
    if (disclosed(normalizedRecalled.slice(start, start + MATCH_WINDOW_LENGTH))) {
      return true;
    }
  }
  return false;
}

/**
 * True when any recalled text (whole, or a ≥32-normalized-character window of
 * it) appears in any string value found by walking `value`. Pure, and the
 * single source of truth for "recall never goes to a page" matching: both
 * call sites described above go through this. Text the user typed in this
 * chat (`typedTexts`) is theirs to send, so the parts of a memory it covers
 * don't count.
 */
export function disclosesRecalledMemory(
  value: unknown,
  recalledTexts: readonly string[],
  typedTexts: readonly string[] = []
): boolean {
  const haystacks = collectArgumentStrings(value)
    .map(normalizeForDisclosureCheck)
    .filter((text) => text.length > 0);
  if (haystacks.length === 0) return false;
  const typed = typedTexts.map(normalizeForDisclosureCheck);

  for (const recalled of recalledTexts) {
    const normalizedRecalled = normalizeForDisclosureCheck(recalled);
    if (normalizedRecalled.length < MIN_RECALLED_TEXT_LENGTH) continue;
    for (const haystack of haystacks) {
      if (recalledTextAppearsIn(haystack, normalizedRecalled, typed)) return true;
    }
  }
  return false;
}

// A web address in a memory's text, with or without its scheme:
// "todomvc.com/a/b". Not the domain of an email address.
const ADDRESS_IN_TEXT =
  /(?<![\w@.-])(?:https?:\/\/)?(?:[a-z0-9-]+\.)+[a-z]{2,}(?::\d+)?(?:\/[^\s"'<>()[\]{}`?#]*)?/gi;

/** Host (with any port) and path, without "www." or a trailing slash, for comparing addresses. */
function addressKey(address: string): string | undefined {
  try {
    const url = new URL(/^https?:\/\//i.test(address) ? address : `https://${address}`);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined;
    return `${url.host.replace(/^www\./, '')}${url.pathname.replace(/\/+$/, '')}`.toLowerCase();
  } catch {
    return undefined;
  }
}

/**
 * What of an address webpane_open would open still needs the memory check.
 * Going back to a page a memory names sends the site only its own address,
 * which it served: when the address's host, port and path are exactly one a
 * recalled text mentions, only its query, fragment and user info are checked.
 * Otherwise the whole address is, so memory put into a path, a query or
 * another site's address is still refused.
 */
export function openedAddressToCheck(url: string, recalledTexts: readonly string[]): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return url;
  }
  const opened = addressKey(url);
  if (!opened || !/^https?:\/\//i.test(url)) return url;
  const remembered = recalledTexts.some((text) =>
    [...text.matchAll(ADDRESS_IN_TEXT)].some(
      (match) => addressKey(match[0].replace(/[.,;:!]+$/, '')) === opened
    )
  );
  if (!remembered) return url;
  return [parsed.username, parsed.password, parsed.search, parsed.hash].join(' ').trim();
}

// The pane's own tools, and which of their arguments a site ever receives.
// Everything else on the pages server is a site's tool, all of whose arguments
// go to the page. Reasons for the user, levels and refs stay in the app.
const PANE_TOOLS_REACHING_A_PAGE: Record<string, (args: Record<string, unknown>) => unknown> = {
  webpane_open: (args) => args.url,
  webpane_act: (args) =>
    Array.isArray(args.actions)
      ? args.actions.map((action) => (action as { text?: unknown } | null)?.text)
      : undefined,
  webpane_read: () => undefined,
  webpane_snapshot: () => undefined,
  // The page never reads the passage, but sees where it was scrolled to.
  webpane_point: (args) => args.text,
  webpane_close: () => undefined,
  set_site_level: () => undefined,
  // Its site is opened only when it has the named tool, and gets its own origin.
  webpane_tool_run: (args) => args.input,
  // Not a page, but the query goes to Otari and the search provider behind it.
  web_search: (args) => args.query,
};

/**
 * What of a pages-server call the disclosure check looks at: the address
 * webpane_open would open (see openedAddressToCheck) with the passage it would
 * show, or what pageBoundArguments says a site receives.
 */
export function argumentsToCheck(
  tool: string,
  args: Record<string, unknown>,
  recalledTexts: readonly string[]
): unknown {
  if (tool === 'webpane_open' && typeof args.url === 'string') {
    return [openedAddressToCheck(args.url, recalledTexts), args.show];
  }
  return pageBoundArguments(tool, args);
}

/** The part of a pages-server call that a site would receive, for the disclosure check. */
export function pageBoundArguments(tool: string, args: Record<string, unknown>): unknown {
  const pick = Object.hasOwn(PANE_TOOLS_REACHING_A_PAGE, tool)
    ? PANE_TOOLS_REACHING_A_PAGE[tool]
    : undefined;
  return pick ? pick(args) : args;
}

/** An MCP tool error message for a refused call. Never includes the memory text itself. */
export const DISCLOSURE_REFUSAL_MESSAGE =
  'Refused: this call would send something from your memory to a page or a search service.';

/**
 * The renderer's side of the `skink-memory:contains-recalled` IPC: lets the
 * site-server receipt path (siteServerReceipts.ts) ask main whether a call's
 * arguments matched recalled memory, without the recalled texts themselves
 * ever reaching the renderer. Declared here, not in skink/memory/types.ts,
 * which another unit owns right now; preload.ts widens window.electron.memory
 * to `MemoryBridge & DisclosureIpcBridge` to carry it.
 */
export interface DisclosureIpcBridge {
  containsRecalled(sessionId: string, text: string): Promise<boolean>;
}

/** Matches getMemoryBridge in memoryBridge.ts: reads window.electron dynamically so this works whether or not preload.ts's change has landed. */
export function getDisclosureBridge(): DisclosureIpcBridge | undefined {
  const electron = (window as { electron?: unknown }).electron;
  if (!electron) return undefined;
  const memory = (electron as { memory?: Partial<DisclosureIpcBridge> }).memory;
  return memory && typeof memory.containsRecalled === 'function'
    ? (memory as DisclosureIpcBridge)
    : undefined;
}

/** Matches the convention in pagesMcpServer.ts and memoryHost.ts: a minimal structural type, so tests never need the real 'electron' module. */
export interface IpcMainLike {
  handle(channel: string, listener: (...args: unknown[]) => unknown): void;
}

/**
 * Registers the main-process side of `skink-memory:contains-recalled`,
 * backed by the same matcher pagesMcpServer.ts uses to refuse a call.
 * `getRecalledTexts` is injected (rather than importing recalledLedger.ts's
 * recalledTexts directly) so tests can supply a fixed session's memories
 * without going through noteRecalled.
 */
export function registerDisclosureIpc(
  ipcMain: IpcMainLike,
  getRecalledTexts: (sessionId: string) => readonly string[]
): void {
  ipcMain.handle('skink-memory:contains-recalled', (...args: unknown[]) => {
    const [, sessionId, text] = args as [unknown, string, string];
    return disclosesRecalledMemory(
      String(text),
      getRecalledTexts(String(sessionId)),
      typedTexts(String(sessionId))
    );
  });
  ipcMain.handle('skink-memory:note-typed', (...args: unknown[]) => {
    const [, sessionId, text] = args as [unknown, string, string];
    noteTyped(String(sessionId), String(text));
  });
}
