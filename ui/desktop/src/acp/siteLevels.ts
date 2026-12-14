// How far the agent may act on a site (distro/web-panes.md, "Acting levels").
// The user sets a ceiling, overall and per origin; the agent works at a level
// under it, per chat and origin. Level 5, destructive actions without asking,
// isn't a level anyone can set: the gates (actionGate.ts, webPane.ts) always ask for those.
// Level 2, "point at things", was merged into guiding once pointing worked at
// every level; the numbers stay as they were so saved settings keep meaning
// the same, and a saved 2 reads as 1.
export type ActingLevel = 1 | 3 | 4;
export const ACTING_LEVELS: readonly ActingLevel[] = [1, 3, 4];
const MERGED_INTO_GUIDING = 2;

export interface OriginPrefs {
  ceiling: ActingLevel;
  askBeforeRaising: boolean;
}

export interface ActingPrefs extends OriginPrefs {
  origins: Record<string, OriginPrefs>;
}

export interface LevelChange {
  id: string;
  sessionId: string;
  origin: string;
  from: ActingLevel;
  to: ActingLevel;
  by: 'agent' | 'user';
  reason?: string;
  undone: boolean;
}

const PREFS_KEY = 'skink.acting';
export const DEFAULT_CEILING: ActingLevel = 3;
const DEFAULTS: ActingPrefs = {
  ceiling: DEFAULT_CEILING,
  askBeforeRaising: true,
  origins: {},
};

export function isActingLevel(value: unknown): value is ActingLevel {
  return value === 1 || value === 3 || value === 4;
}

function readOriginPrefs(value: unknown): OriginPrefs | null {
  if (typeof value !== 'object' || value === null) return null;
  const { ceiling: stored, askBeforeRaising } = value as Record<string, unknown>;
  const ceiling = stored === MERGED_INTO_GUIDING ? 1 : stored;
  if (!isActingLevel(ceiling)) return null;
  return { ceiling, askBeforeRaising: askBeforeRaising !== false };
}

function readPrefs(): ActingPrefs {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(PREFS_KEY) ?? 'null');
    const overall = readOriginPrefs(stored);
    if (!overall) return DEFAULTS;
    const origins: Record<string, OriginPrefs> = {};
    const storedOrigins = (stored as { origins?: unknown }).origins;
    if (typeof storedOrigins === 'object' && storedOrigins !== null) {
      for (const [origin, value] of Object.entries(storedOrigins)) {
        const prefs = readOriginPrefs(value);
        if (prefs) origins[origin] = prefs;
      }
    }
    return { ...overall, origins };
  } catch {
    return DEFAULTS;
  }
}

let prefs = readPrefs();
const levels = new Map<string, ActingLevel>();
const changes = new Map<string, LevelChange>();
const latestBySite = new Map<string, string>();
const listeners = new Set<() => void>();
let changeCounter = 0;

function siteKey(sessionId: string, origin: string): string {
  return `${sessionId} ${origin}`;
}

function notify(): void {
  for (const listener of listeners) listener();
}

export function subscribeToLevels(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function persist(next: ActingPrefs): void {
  prefs = next;
  localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  notify();
}

/** A stable snapshot until something changes, for useSyncExternalStore. */
export function getActingPrefs(): ActingPrefs {
  return prefs;
}

export function setOverallPrefs(update: Partial<OriginPrefs>): void {
  persist({ ...prefs, ...update });
}

/** `null` removes the site's own setting, so the overall one applies again. */
export function setOriginPrefs(origin: string, update: OriginPrefs | null): void {
  const origins = { ...prefs.origins };
  if (update) origins[origin] = update;
  else delete origins[origin];
  persist({ ...prefs, origins });
}

function prefsFor(origin: string): OriginPrefs {
  return prefs.origins[origin] ?? prefs;
}

export function ceilingFor(origin: string): ActingLevel {
  return prefsFor(origin).ceiling;
}

export function asksBeforeRaising(origin: string): boolean {
  return prefsFor(origin).askBeforeRaising;
}

// A site starts at "act with your OK" or the ceiling, whichever is lower, so
// moving up only ever matters for acting on its own. Lowering the ceiling
// lowers every level above it at once.
export function currentLevel(sessionId: string, origin: string): ActingLevel {
  const level = levels.get(siteKey(sessionId, origin)) ?? 3;
  return Math.min(level, ceilingFor(origin)) as ActingLevel;
}

/** Callers check the ceiling and ask the user first; this only records the change. */
export function changeLevel(
  sessionId: string,
  origin: string,
  to: ActingLevel,
  by: LevelChange['by'],
  reason?: string
): LevelChange | null {
  const from = currentLevel(sessionId, origin);
  const clamped = Math.min(to, ceilingFor(origin)) as ActingLevel;
  if (clamped === from) return null;
  levels.set(siteKey(sessionId, origin), clamped);
  const change: LevelChange = {
    id: `level-${++changeCounter}`,
    sessionId,
    origin,
    from,
    to: clamped,
    by,
    reason,
    undone: false,
  };
  changes.set(change.id, change);
  latestBySite.set(siteKey(sessionId, origin), change.id);
  notify();
  return change;
}

export function getLevelChange(id: string): LevelChange | undefined {
  return changes.get(id);
}

export function latestChange(sessionId: string, origin: string): LevelChange | undefined {
  const id = latestBySite.get(siteKey(sessionId, origin));
  return id ? changes.get(id) : undefined;
}

const claimedBy = new Map<string, string>();
const claimedChanges = new Set<string>();

/**
 * The change a set_site_level call in the chat made. The pane tool never sees
 * goose's tool call ID, so a call claims the oldest unclaimed agent change
 * that asked for the same level and reason; the chat renders calls in order.
 */
export function changeForToolCall(
  sessionId: string,
  toolCallId: string,
  to: unknown,
  reason: unknown
): LevelChange | undefined {
  const claimed = claimedBy.get(toolCallId);
  if (claimed) return changes.get(claimed);
  if (typeof reason !== 'string') return undefined;
  const match = [...changes.values()].find(
    (change) =>
      !claimedChanges.has(change.id) &&
      change.sessionId === sessionId &&
      change.by === 'agent' &&
      change.to === to &&
      change.reason === reason.trim()
  );
  if (!match) return undefined;
  claimedBy.set(toolCallId, match.id);
  claimedChanges.add(match.id);
  return match;
}

/** Only the latest change on a site can be undone, so an undo never overwrites a later choice. */
export function canUndo(change: LevelChange): boolean {
  return !change.undone && latestBySite.get(siteKey(change.sessionId, change.origin)) === change.id;
}

/** Puts the level back to where this change found it. Undoing never raises past the ceiling. */
export function undoLevelChange(id: string): void {
  const change = changes.get(id);
  if (!change || !canUndo(change)) return;
  levels.set(siteKey(change.sessionId, change.origin), change.from);
  changes.set(id, { ...change, undone: true });
  notify();
}

export function resetSiteLevelsForTests(): void {
  localStorage.removeItem(PREFS_KEY);
  prefs = DEFAULTS;
  levels.clear();
  changes.clear();
  latestBySite.clear();
  claimedBy.clear();
  claimedChanges.clear();
  changeCounter = 0;
}

export function reloadSiteLevelsForTests(): void {
  prefs = readPrefs();
}
