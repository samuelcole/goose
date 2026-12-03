// Expose grants: one decision per origin that covers both a page's own tools
// and its site's MCP server (see distro/agent-workflow.md's page/fragment
// trust invariant). A grant widens what the agent can reach, so only the
// user's own answer -- "This session", "Always" or "No" -- can create one.
const ALWAYS_ORIGINS_KEY = 'goose.pages.alwaysOrigins';
const LEGACY_ALLOWED_ORIGINS_KEY = 'goose.webPane.allowedOrigins';

export type GrantAnswer = 'session' | 'always' | 'no';

export interface GrantPrompt {
  sessionId: string;
  origin: string;
  answer: (choice: GrantAnswer) => void;
}

export interface PendingBanner {
  sessionId: string;
  origin: string;
}

function readOrigins(key: string): Set<string> {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(key) ?? '[]');
    return new Set(Array.isArray(stored) ? stored.filter((o) => typeof o === 'string') : []);
  } catch {
    return new Set();
  }
}

function migrateLegacyAllowedOrigins(): Set<string> {
  const current = readOrigins(ALWAYS_ORIGINS_KEY);
  const legacy = readOrigins(LEGACY_ALLOWED_ORIGINS_KEY);
  if (legacy.size === 0) return current;
  for (const origin of legacy) current.add(origin);
  localStorage.setItem(ALWAYS_ORIGINS_KEY, JSON.stringify([...current]));
  localStorage.removeItem(LEGACY_ALLOWED_ORIGINS_KEY);
  return current;
}

let alwaysOrigins = migrateLegacyAllowedOrigins();
const sessionOrigins = new Map<string, Set<string>>();
const banners = new Map<string, PendingBanner>();
let prompt: GrantPrompt | null = null;
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) listener();
}

export function subscribeToGrants(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function persistAlways(): void {
  localStorage.setItem(ALWAYS_ORIGINS_KEY, JSON.stringify([...alwaysOrigins]));
}

export function hasGrant(sessionId: string, origin: string): boolean {
  return alwaysOrigins.has(origin) || (sessionOrigins.get(sessionId)?.has(origin) ?? false);
}

function grantOrigin(sessionId: string, origin: string, scope: 'session' | 'always'): void {
  if (scope === 'always') {
    alwaysOrigins.add(origin);
    persistAlways();
    sessionOrigins.get(sessionId)?.delete(origin);
  } else {
    const origins = sessionOrigins.get(sessionId) ?? new Set<string>();
    origins.add(origin);
    sessionOrigins.set(sessionId, origins);
  }
  notify();
}

/** Takes effect live: callers drop that origin's tools and site server themselves. */
export function revokeGrant(origin: string): void {
  alwaysOrigins.delete(origin);
  persistAlways();
  for (const origins of sessionOrigins.values()) origins.delete(origin);
  for (const [sessionId, banner] of banners) {
    if (banner.origin === origin) banners.delete(sessionId);
  }
  notify();
}

export function endSession(sessionId: string): void {
  sessionOrigins.delete(sessionId);
  banners.delete(sessionId);
}

export function listAlwaysOrigins(): string[] {
  return [...alwaysOrigins].sort();
}

export function getGrantPrompt(): GrantPrompt | null {
  return prompt;
}

/** The agent asked to open `origin`; resolves once the user answers (or immediately if already granted). */
export function requestGrant(sessionId: string, origin: string): Promise<GrantAnswer> {
  if (hasGrant(sessionId, origin)) return Promise.resolve('session');
  return new Promise((resolve) => {
    prompt?.answer('no');
    prompt = {
      sessionId,
      origin,
      answer: (choice) => {
        if (prompt?.sessionId === sessionId && prompt?.origin === origin) prompt = null;
        if (choice !== 'no') grantOrigin(sessionId, origin, choice);
        notify();
        resolve(choice);
      },
    };
    notify();
  });
}

/** The user navigated the pane themselves to a page that offers tools or a server, with no grant yet. */
export function noteUngrantedOffer(sessionId: string, origin: string): void {
  if (hasGrant(sessionId, origin)) {
    if (banners.delete(sessionId)) notify();
    return;
  }
  const existing = banners.get(sessionId);
  // Idempotent: a listener (e.g. reconcileDocument) may re-report the same
  // unanswered offer on every grants change, which must not re-notify forever.
  if (existing?.origin === origin) return;
  banners.set(sessionId, { sessionId, origin });
  notify();
}

export function clearBanner(sessionId: string): void {
  if (banners.delete(sessionId)) notify();
}

export function getBanner(sessionId: string): PendingBanner | null {
  return banners.get(sessionId) ?? null;
}

export function answerBanner(sessionId: string, scope: 'session' | 'always'): void {
  const banner = banners.get(sessionId);
  if (!banner) return;
  grantOrigin(sessionId, banner.origin, scope);
  banners.delete(sessionId);
  notify();
}

export function resetPageGrantsForTests(): void {
  alwaysOrigins = new Set();
  sessionOrigins.clear();
  banners.clear();
  prompt = null;
  localStorage.removeItem(ALWAYS_ORIGINS_KEY);
  localStorage.removeItem(LEGACY_ALLOWED_ORIGINS_KEY);
}
