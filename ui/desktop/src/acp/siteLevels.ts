// How far the agent may act on a site (distro/web-panes.md, "Acting levels").
// The user sets a ceiling, overall and per origin; the agent works at a level
// under it, per chat and origin. Level 5, destructive actions without asking,
// isn't a level anyone can set: the gate (actionGate.ts) always asks for those.
export type ActingLevel = 1 | 2 | 3 | 4;

export interface OriginPrefs {
  ceiling: ActingLevel;
  askBeforeRaising: boolean;
}

export interface ActingPrefs extends OriginPrefs {
  answered: boolean;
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
  answered: false,
  origins: {},
};

export function isActingLevel(value: unknown): value is ActingLevel {
  return value === 1 || value === 2 || value === 3 || value === 4;
}

function readOriginPrefs(value: unknown): OriginPrefs | null {
  if (typeof value !== 'object' || value === null) return null;
  const { ceiling, askBeforeRaising } = value as Record<string, unknown>;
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
    return { ...overall, answered: (stored as { answered?: unknown }).answered === true, origins };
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

export function setOverallPrefs(update: Partial<OriginPrefs> & { answered?: boolean }): void {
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

/** The agent's change a set_site_level call made, matched on what it asked for. */
export function findAgentChange(
  sessionId: string,
  to: unknown,
  reason: unknown
): LevelChange | undefined {
  if (typeof reason !== 'string') return undefined;
  const found = [...changes.values()].filter(
    (change) =>
      change.sessionId === sessionId &&
      change.by === 'agent' &&
      change.to === to &&
      change.reason === reason.trim()
  );
  return found.at(-1);
}

/** Puts the level back to where this change found it. Undoing never raises past the ceiling. */
export function undoLevelChange(id: string): void {
  const change = changes.get(id);
  if (!change || change.undone) return;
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
  changeCounter = 0;
}

export function reloadSiteLevelsForTests(): void {
  prefs = readPrefs();
}
