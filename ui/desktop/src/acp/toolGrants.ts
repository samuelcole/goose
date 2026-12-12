// The user's "don't ask again" for one of the agent's own site tools
// (distro/web-panes.md, "Your own site tools"). A grant is for one site, one
// tool name and that tool's exact revision (`toolRevision` in siteToolsPane.ts),
// kept whole rather than hashed so no other tool can match it. A changed tool
// no longer matches, and saving or removing a tool revokes its grant, so the
// user is asked again about anything they haven't seen.
const STORAGE_KEY = 'skink.toolGrants';

type Grants = Record<string, Record<string, string>>;

let grants: Grants | null = null;
const listeners = new Set<() => void>();

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function load(): Grants {
  if (grants) return grants;
  grants = {};
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null');
    if (isRecord(stored)) {
      for (const [origin, tools] of Object.entries(stored)) {
        if (!isRecord(tools)) continue;
        const kept = Object.entries(tools).filter(
          (entry): entry is [string, string] => typeof entry[1] === 'string'
        );
        if (kept.length) grants[origin] = Object.fromEntries(kept);
      }
    }
  } catch {
    // Unreadable grants grant nothing: the user is asked again.
  }
  return grants;
}

function save(next: Grants): void {
  grants = next;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Kept for this run of the app only.
  }
  for (const listener of listeners) listener();
}

export function hasToolGrant(origin: string, name: string, revision: string): boolean {
  return load()[origin]?.[name] === revision;
}

export function grantTool(origin: string, name: string, revision: string): void {
  const current = load();
  save({ ...current, [origin]: { ...current[origin], [name]: revision } });
}

export function revokeTool(origin: string, name: string): void {
  const current = load();
  if (!current[origin]?.[name]) return;
  const { [name]: _revoked, ...rest } = current[origin];
  const next = { ...current };
  if (Object.keys(rest).length) next[origin] = rest;
  else delete next[origin];
  save(next);
}

export function revokeSiteTools(origin: string): void {
  const current = load();
  if (!current[origin]) return;
  const { [origin]: _revoked, ...rest } = current;
  save(rest);
}

/** The names of the site's tools that run without asking. */
export function grantedTools(origin: string): string[] {
  return Object.keys(load()[origin] ?? {});
}

export function subscribeToToolGrants(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function resetToolGrantsForTests(options: { keepStorage?: boolean } = {}): void {
  grants = null;
  if (!options.keepStorage) localStorage.removeItem(STORAGE_KEY);
}
