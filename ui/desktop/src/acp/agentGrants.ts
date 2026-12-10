import {
  isAgentScope,
  type AgentScope,
  type PermissionGrant,
  type PermissionGrantResult,
  type PermissionList,
  OFFERED_SCOPES,
  SITE_ACCESS_SCOPE,
} from '../agentScopes';
import { askForGrant, getGrantPrompt, grantScope, withdrawGrantPrompt } from './pageGrants';

// "Use your agent" grants: what a site in the web pane may ask your agent to do
// for it (window.agent). The reverse of an expose grant (pageGrants.ts), where
// a site offers tools to your agent, and kept apart from it: offering tools and
// borrowing your agent carry different risks. Only the user's own answer can
// widen one: "This session", "Always", "Not now" or "Never".
const ALWAYS_KEY = 'goose.pages.agentAlways';
const NEVER_KEY = 'goose.pages.agentNever';

export type AgentAnswer = 'session' | 'always' | 'not-now' | 'never';

export interface AgentPrompt {
  sessionId: string;
  documentId: string;
  origin: string;
  scopes: AgentScope[];
  reason: string;
  answer: (choice: AgentAnswer) => void;
}

interface QueuedPrompt extends AgentPrompt {
  withdraw: () => void;
}

export interface AgentSites {
  allowed: string[];
  blocked: string[];
}

function readAlways(): Map<string, Set<AgentScope>> {
  const always = new Map<string, Set<AgentScope>>();
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(ALWAYS_KEY) ?? '{}');
    if (typeof stored !== 'object' || stored === null || Array.isArray(stored)) return always;
    for (const [origin, scopes] of Object.entries(stored)) {
      if (!Array.isArray(scopes)) continue;
      const valid = scopes.filter((s): s is AgentScope => typeof s === 'string' && isAgentScope(s));
      if (valid.length > 0) always.set(origin, new Set(valid));
    }
  } catch {
    // Unreadable data grants nothing.
  }
  return always;
}

function readNever(): Set<string> {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(NEVER_KEY) ?? '[]');
    return new Set(Array.isArray(stored) ? stored.filter((o) => typeof o === 'string') : []);
  } catch {
    return new Set();
  }
}

let always = readAlways();
let never = readNever();
const sessionGrants = new Map<string, Map<string, Set<AgentScope>>>();
// "Not now" quiets one page: the same document asking again gets no prompt,
// and the next visit (a new document) asks again.
const notNow = new Set<string>();
// Site-access questions a page raised through requestPermissions(), and the
// pages that heard No: like Not now, that page isn't asked again.
const siteAccessAsking = new Map<string, string>();
const siteAccessDeclined = new Set<string>();
const queue: QueuedPrompt[] = [];
const listeners = new Set<() => void>();
// Cached so listAgentSites() returns a stable reference between changes: it
// backs a useSyncExternalStore snapshot.
let sites: AgentSites = snapshotSites();

function snapshotSites(): AgentSites {
  return { allowed: [...always.keys()].sort(), blocked: [...never].sort() };
}

function changed(): void {
  sites = snapshotSites();
  for (const listener of listeners) listener();
}

function persist(): void {
  const stored: Record<string, AgentScope[]> = {};
  for (const [origin, scopes] of always) stored[origin] = [...scopes];
  localStorage.setItem(ALWAYS_KEY, JSON.stringify(stored));
  localStorage.setItem(NEVER_KEY, JSON.stringify([...never]));
}

function documentKey(sessionId: string, documentId: string): string {
  return `${sessionId}\n${documentId}`;
}

export function subscribeToAgentGrants(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function grantFor(sessionId: string, origin: string, scope: string): PermissionGrant {
  if (scope === SITE_ACCESS_SCOPE) {
    const access = grantScope(sessionId, origin);
    return access === 'always' ? 'granted-always' : access ? 'granted-once' : 'not-granted';
  }
  if (!isAgentScope(scope)) return 'not-granted';
  if (never.has(origin)) return 'denied';
  if (always.get(origin)?.has(scope)) return 'granted-always';
  if (sessionGrants.get(sessionId)?.get(origin)?.has(scope)) return 'granted-once';
  return 'not-granted';
}

export function hasAgentScope(sessionId: string, origin: string, scope: AgentScope): boolean {
  return grantFor(sessionId, origin, scope).startsWith('granted');
}

function resultFor(sessionId: string, origin: string, scopes: string[]): PermissionGrantResult {
  const result: Record<string, PermissionGrant> = {};
  for (const scope of scopes) result[scope] = grantFor(sessionId, origin, scope);
  return {
    granted: scopes.length > 0 && Object.values(result).every((g) => g.startsWith('granted')),
    scopes: result,
    allowedTools: [],
  };
}

export function listAgentPermissions(sessionId: string, origin: string): PermissionList {
  const { scopes, allowedTools } = resultFor(sessionId, origin, [...OFFERED_SCOPES]);
  return { origin, scopes, allowedTools };
}

function grant(sessionId: string, origin: string, scopes: AgentScope[], answer: AgentAnswer) {
  if (answer === 'always') {
    const existing = always.get(origin) ?? new Set<AgentScope>();
    for (const scope of scopes) existing.add(scope);
    always.set(origin, existing);
    persist();
  } else if (answer === 'session') {
    const origins = sessionGrants.get(sessionId) ?? new Map<string, Set<AgentScope>>();
    const existing = origins.get(origin) ?? new Set<AgentScope>();
    for (const scope of scopes) existing.add(scope);
    origins.set(origin, existing);
    sessionGrants.set(sessionId, origins);
  } else if (answer === 'never') {
    never.add(origin);
    always.delete(origin);
    for (const origins of sessionGrants.values()) origins.delete(origin);
    persist();
  }
}

/**
 * A page asked to use your agent. Resolves once the user answers, or at once
 * when there's nothing to ask: everything asked for is already granted, the
 * site is blocked ("Never"), this page was told "Not now", or none of the
 * scopes are ones Skink offers. mcp:servers.register is asked for with the
 * site-access prompt instead, after this one.
 */
export async function requestAgentPermissions(
  sessionId: string,
  documentId: string,
  origin: string,
  scopes: string[],
  reason: string
): Promise<PermissionGrantResult> {
  const asked = [...new Set(scopes)];
  const needed = asked.filter(
    (s): s is AgentScope => isAgentScope(s) && grantFor(sessionId, origin, s) === 'not-granted'
  );
  const key = documentKey(sessionId, documentId);
  if (needed.length > 0 && !notNow.has(key)) {
    await askToUseAgent(sessionId, documentId, origin, needed, reason);
  }
  if (
    asked.includes(SITE_ACCESS_SCOPE) &&
    grantFor(sessionId, origin, SITE_ACCESS_SCOPE) === 'not-granted' &&
    !siteAccessDeclined.has(key) &&
    // Never replaces a site-access question already up (the agent's, say):
    // the page can ask again once that's answered.
    !getGrantPrompt()
  ) {
    siteAccessAsking.set(key, origin);
    const answer = await askForGrant(sessionId, origin);
    siteAccessAsking.delete(key);
    if (answer === 'no') siteAccessDeclined.add(key);
  }
  return resultFor(sessionId, origin, asked);
}

function askToUseAgent(
  sessionId: string,
  documentId: string,
  origin: string,
  needed: AgentScope[],
  reason: string
): Promise<void> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (answer: AgentAnswer | null) => {
      if (done) return;
      done = true;
      const index = queue.indexOf(entry);
      if (index >= 0) queue.splice(index, 1);
      if (answer === 'not-now') notNow.add(documentKey(sessionId, documentId));
      else if (answer) grant(sessionId, origin, needed, answer);
      changed();
      resolve();
    };
    const entry: QueuedPrompt = {
      sessionId,
      documentId,
      origin,
      scopes: needed,
      reason,
      answer: (choice) => finish(choice),
      withdraw: () => finish(null),
    };
    queue.push(entry);
    changed();
  });
}

/**
 * The question to show, if any: the oldest one waiting, or the oldest for one
 * chat. Requests wait their turn rather than replace one being shown.
 */
export function getAgentPrompt(sessionId?: string): AgentPrompt | null {
  return queue.find((entry) => sessionId === undefined || entry.sessionId === sessionId) ?? null;
}

export function sessionsAskingToUseAgent(): string[] {
  return queue.map((entry) => entry.sessionId);
}

/** A page went away (or its request timed out): take its questions down, granting nothing. */
export function withdrawAgentPrompts(sessionId: string, documentId?: string): void {
  for (const [key, origin] of [...siteAccessAsking]) {
    if (
      key === documentKey(sessionId, documentId ?? '') ||
      (documentId === undefined && key.startsWith(`${sessionId}\n`))
    ) {
      siteAccessAsking.delete(key);
      withdrawGrantPrompt(sessionId, origin);
    }
  }
  for (const entry of [...queue]) {
    if (
      entry.sessionId === sessionId &&
      (documentId === undefined || entry.documentId === documentId)
    ) {
      entry.withdraw();
    }
  }
}

export function listAgentSites(): AgentSites {
  return sites;
}

/** Settings: forget everything about a site, so it has no grant and may ask again. Takes effect at once. */
export function forgetAgentSite(origin: string): void {
  always.delete(origin);
  never.delete(origin);
  for (const origins of sessionGrants.values()) origins.delete(origin);
  persist();
  changed();
}

export function resetAgentGrantsForTests(): void {
  always = new Map();
  never = new Set();
  sessionGrants.clear();
  notNow.clear();
  siteAccessAsking.clear();
  siteAccessDeclined.clear();
  queue.length = 0;
  localStorage.removeItem(ALWAYS_KEY);
  localStorage.removeItem(NEVER_KEY);
  sites = snapshotSites();
}
