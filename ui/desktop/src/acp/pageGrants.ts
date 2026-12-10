// Expose grants: one decision per origin that covers both a page's own tools
// and its site's MCP server (see distro/agent-workflow.md's page/fragment
// trust invariant). A grant widens what the agent can reach, so only the
// user's own answer -- "This session", "Always" or "No" -- can create one.
const ALWAYS_ORIGINS_KEY = 'goose.pages.alwaysOrigins';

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

// The old "may the agent open this site?" answers aren't carried over: an
// expose grant covers more, so each site is asked again.
let alwaysOrigins = readOrigins(ALWAYS_ORIGINS_KEY);
// Cached so listAlwaysOrigins() returns a stable reference between changes:
// it backs a useSyncExternalStore snapshot, which must not look "changed" on
// every render or React re-renders forever.
let alwaysOriginsList = [...alwaysOrigins].sort();
const sessionOrigins = new Map<string, Set<string>>();
const banners = new Map<string, PendingBanner>();
// Origins whose offer the user put away with "Not now", per chat: not offered
// again there, and nothing granted.
const dismissedOffers = new Map<string, Set<string>>();
let prompt: GrantPrompt | null = null;
// Takes the current question down without it counting as the user's answer.
let withdrawCurrent: (() => void) | null = null;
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
  alwaysOriginsList = [...alwaysOrigins].sort();
  localStorage.setItem(ALWAYS_ORIGINS_KEY, JSON.stringify(alwaysOriginsList));
}

export function hasGrant(sessionId: string, origin: string): boolean {
  return alwaysOrigins.has(origin) || (sessionOrigins.get(sessionId)?.has(origin) ?? false);
}

export function grantScope(sessionId: string, origin: string): 'always' | 'session' | null {
  if (alwaysOrigins.has(origin)) return 'always';
  return sessionOrigins.get(sessionId)?.has(origin) ? 'session' : null;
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
  for (const [id, banner] of banners) {
    if (banner.origin === origin && hasGrant(id, origin)) banners.delete(id);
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

export function listAlwaysOrigins(): string[] {
  return alwaysOriginsList;
}

export function getGrantPrompt(): GrantPrompt | null {
  return prompt;
}

/** The agent asked to open `origin`; resolves once the user answers (or immediately if already granted). */
export function requestGrant(sessionId: string, origin: string): Promise<GrantAnswer> {
  return askForGrant(sessionId, origin).then((answer) => (answer === 'withdrawn' ? 'no' : answer));
}

/**
 * Like requestGrant, but says when the question came down without the user
 * answering it: replaced by another, or withdrawn because its asker went away.
 */
export function askForGrant(sessionId: string, origin: string): Promise<GrantAnswer | 'withdrawn'> {
  if (hasGrant(sessionId, origin)) return Promise.resolve('session');
  return new Promise((resolve) => {
    withdrawCurrent?.();
    // A prompt answers once. A click on one already withdrawn or replaced
    // (its buttons can outlive it by a render) grants nothing and leaves
    // whatever prompt is current alone.
    let answered = false;
    const asked: GrantPrompt = {
      sessionId,
      origin,
      answer: (choice) => {
        if (answered) return;
        answered = true;
        if (prompt === asked) prompt = null;
        if (choice !== 'no') grantOrigin(sessionId, origin, choice);
        notify();
        resolve(choice);
      },
    };
    const withdraw = () => {
      if (answered) return;
      answered = true;
      if (prompt === asked) {
        prompt = null;
        withdrawCurrent = null;
      }
      notify();
      resolve('withdrawn');
    };
    prompt = asked;
    withdrawCurrent = withdraw;
    notify();
  });
}

/** The agent's request was cancelled before the user answered: take the question down and grant nothing. */
export function withdrawGrantPrompt(sessionId: string, origin: string): void {
  if (prompt?.sessionId === sessionId && prompt.origin === origin) withdrawCurrent?.();
}

/** The user navigated the pane themselves to a page that offers tools or a server, with no grant yet. */
export function noteUngrantedOffer(sessionId: string, origin: string): void {
  if (hasGrant(sessionId, origin)) {
    if (banners.delete(sessionId)) notify();
    return;
  }
  if (dismissedOffers.get(sessionId)?.has(origin)) return;
  const existing = banners.get(sessionId);
  // Idempotent: a listener (e.g. reconcileDocument) may re-report the same
  // unanswered offer on every grants change, which must not re-notify forever.
  if (existing?.origin === origin) return;
  banners.set(sessionId, { sessionId, origin });
  notify();
}

export function sessionsWithGrantQuestions(): string[] {
  return [...banners.keys(), ...(prompt ? [prompt.sessionId] : [])];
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
}

/** "Not now": put the offer away for this chat, granting nothing. */
export function dismissOffer(sessionId: string): void {
  const banner = banners.get(sessionId);
  if (!banner) return;
  const dismissed = dismissedOffers.get(sessionId) ?? new Set<string>();
  dismissed.add(banner.origin);
  dismissedOffers.set(sessionId, dismissed);
  banners.delete(sessionId);
  notify();
}

export function resetPageGrantsForTests(): void {
  dismissedOffers.clear();
  withdrawCurrent = null;
  alwaysOrigins = new Set();
  alwaysOriginsList = [];
  sessionOrigins.clear();
  banners.clear();
  prompt = null;
  localStorage.removeItem(ALWAYS_ORIGINS_KEY);
}
