// Learning a site's map from what actually ran, once a turn has finished,
// instead of asking the agent to write one mid-task. The app already sees
// every page the agent opens and every click and keystroke it makes, so
// it records them in order here and, when the turn completes, saves the
// pages as sections and the steps as a workflow. No model call is involved,
// and a failed or stopped turn teaches nothing. Typed text is kept only as a
// {placeholder}, and everything passes the leak check in mapPrivacy.ts.
import { pageKind } from './pageKinds';
import { getTextAndImageContent, type Message } from '../types/message';
import { getDisclosureBridge } from '../skink/memory/disclosureGuard';
import {
  siteLooksSignedIn,
  inSiteVocabulary,
  learnedMapsOn,
  noteActionRan,
  notePersonalText,
  saveLearned,
} from './agentMaps';
import { isBotCheck } from './botCheck';
import type { ObservedAction } from '../webPaneObserve';
import type { PressKey } from '../webPaneAct';

type Entry =
  | { origin: string; do: 'open'; path: string; title: string }
  | { origin: string; do: 'click' | 'type'; role: string; name: string; under?: string }
  | { origin: string; do: 'press'; role: string; name: string; key: PressKey; under?: string };

// What the agent read, kept apart from the steps: a read changes nothing on
// the page, so it's never a step, but a turn that only opened a kind of page
// and read it is a task worth a tool once it repeats.
const reads = new Map<string, { origin: string; path: string; title: string }[]>();

export interface TracedAction {
  do: 'click' | 'type' | 'press';
  role: string;
  name: string;
  under?: string;
  text?: string;
  // For a press: which key, from the fixed set webPaneAct.ts allows.
  key?: PressKey;
}

const MAX_ENTRIES = 60;
export const READ_HINT = 'Read what the page shows';
const traces = new Map<string, Entry[]>();

function push(sessionId: string, entry: Entry): void {
  const trace = traces.get(sessionId) ?? [];
  if (trace.length < MAX_ENTRIES) trace.push(entry);
  traces.set(sessionId, trace);
}

export function startMapTurn(sessionId: string, message: Message): void {
  traces.delete(sessionId);
  reads.delete(sessionId);
  notePersonalText(sessionId, getTextAndImageContent(message).textContent, 'said');
}

/** A page the agent opened. Pages that answered with an error, and bot checks, aren't learned. */
export function traceOpen(sessionId: string, url: string, title: string, status?: number): void {
  if (status !== undefined && status >= 400) return;
  if (isBotCheck(url, title)) return;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return;
  noteActionRan(sessionId, parsed.origin, { do: 'open', url });
  push(sessionId, { origin: parsed.origin, do: 'open', path: parsed.pathname || '/', title });
}

/** A click, typing or key press that ran on the page. */
export function traceAction(sessionId: string, origin: string, action: TracedAction): void {
  // A press with no key is malformed; nothing webPane.ts sends should hit
  // this, but it's never worth learning.
  if (action.do === 'press' && !action.key) return;
  if (action.do === 'type' && action.text) notePersonalText(sessionId, action.text, 'typed');
  noteActionRan(sessionId, origin, {
    do: action.do,
    role: action.role,
    name: action.name,
    ...(action.do === 'press' ? { key: action.key } : {}),
  });
  push(
    sessionId,
    action.do === 'press'
      ? {
          origin,
          do: 'press',
          role: action.role,
          name: action.name,
          key: action.key!,
          ...(action.under ? { under: action.under } : {}),
        }
      : {
          origin,
          do: action.do,
          role: action.role,
          name: action.name,
          ...(action.under ? { under: action.under } : {}),
        }
  );
}

/** A page the agent read with webpane_read or webpane_snapshot. */
export function traceRead(sessionId: string, url: string, title = ''): void {
  if (isBotCheck(url, title)) return;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return;
  const list = reads.get(sessionId) ?? [];
  if (list.length < MAX_ENTRIES)
    list.push({ origin: parsed.origin, path: parsed.pathname || '/', title });
  reads.set(sessionId, list);
}

export function discardMapTurn(sessionId: string): void {
  traces.delete(sessionId);
  reads.delete(sessionId);
}

// Controls are named by the site's interface. Anything else (a link, a list
// item, a cell) is named by the page's content, which on a signed-in page is
// the user's own: their events, files and orders. Such a name is kept only
// when the site publishes every word of it, in its navigation or its guides.
const CONTROL_ROLES = new Set([
  'button',
  'tab',
  'menuitem',
  'menuitemcheckbox',
  'menuitemradio',
  'searchbox',
  'textbox',
  'combobox',
  'checkbox',
  'radio',
  'switch',
  'slider',
  'spinbutton',
]);

function stepName(origin: string, role: string, name: string): string {
  if (CONTROL_ROLES.has(role) || inSiteVocabulary(origin, name)) return name;
  return /^[a-z]+$/.test(role) ? `{${role}}` : '{item}';
}

function sectionId(path: string): string {
  return path === '/' ? 'home' : path;
}

function sameEntry(a: Entry, b: Entry): boolean {
  if (a.do === 'open' || b.do === 'open')
    return a.do === 'open' && b.do === 'open' && a.path === b.path;
  if (a.do !== b.do || a.role !== b.role || a.name !== b.name) return false;
  return a.do === 'press' && b.do === 'press' ? a.key === b.key : true;
}

// The heading above a step is a hint the agent may or may not pass, and the
// user's own steps never carry one, so it isn't part of what makes two runs
// the same workflow.
function withoutHeading<T extends { action: Record<string, unknown> }>(step: T): T {
  if (!('under' in step.action)) return step;
  const { under: _under, ...action } = step.action;
  return { ...step, action };
}

function hash(text: string): string {
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = (h * 33) ^ text.charCodeAt(i);
  // Letters only: the leak check turns any word with four digits into {id}.
  let n = h >>> 0;
  let out = '';
  do {
    out += String.fromCharCode(97 + (n % 26));
    n = Math.floor(n / 26);
  } while (n > 0);
  return out;
}

/**
 * Saves what the finished turn did on each site. Returns what was saved. A
 * site whose map would repeat a recalled memory isn't learned, just as the
 * agent's own save of it would be refused (pagesMcpServer.ts).
 */
export interface LearnedSite {
  origin: string;
  sections: number;
  workflows: number;
  // Workflows this turn repeated for the first time (distill.ts).
  repeated?: string[];
}

export async function learnMapsAfterTurn(sessionId: string): Promise<LearnedSite[]> {
  const trace = traces.get(sessionId) ?? [];
  const read = reads.get(sessionId) ?? [];
  traces.delete(sessionId);
  if ((trace.length === 0 && read.length === 0) || !(await learnedMapsOn(sessionId))) {
    reads.delete(sessionId);
    return [];
  }
  const learned = await learnTrace(sessionId, trace, false, read);
  reads.delete(sessionId);
  return learned;
}

// The first navigation soon after the user's click or submit is what that
// click or submit did, as with the agent's own clicks: it isn't a step.
const CAUSED_BY_ACTION_MS = 10_000;
const TYPED_ROLES = new Set(['textbox', 'searchbox']);
// A field changed without a submit is a step only when it's set by a click.
// A text field's change is typing, learned from the form it's submitted in.
const TOGGLED_ROLES = new Set(['checkbox', 'radio']);

/**
 * The user's own steps in a closed browsing episode, as the agent's would be
 * traced: an address they went to is an open, a click names its role and
 * label, and a form they submitted is each text field typed into, then its
 * button. Steps the agent took in the episode were learned with its turn.
 * Where the user took over from the agent, their first step's page is where
 * the workflow starts.
 */
function traceOfEpisode(sessionId: string, actions: ObservedAction[]): Entry[] {
  const trace: Entry[] = [];
  const opened = new Set<string>();
  let lastActedAt = -Infinity;
  let awaitingNavigation = false;
  const at = (url: string) => {
    try {
      const parsed = new URL(url);
      return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed : undefined;
    } catch {
      return undefined;
    }
  };
  const open = (url: URL, title: string) => {
    if (isBotCheck(url.href, title)) return;
    noteActionRan(sessionId, url.origin, { do: 'open', url: url.href });
    opened.add(url.origin);
    trace.push({ origin: url.origin, do: 'open', path: url.pathname || '/', title });
  };
  const act = (origin: string, entry: { do: 'click' | 'type'; role: string; name: string }) => {
    noteActionRan(sessionId, origin, entry);
    trace.push({ origin, ...entry });
  };
  for (const action of actions) {
    if (action.by !== 'user' || trace.length >= MAX_ENTRIES) continue;
    const url = at(action.url);
    if (!url) continue;
    if (action.kind === 'navigate') {
      const caused = awaitingNavigation && action.at - lastActedAt <= CAUSED_BY_ACTION_MS;
      awaitingNavigation = false;
      if (!caused) open(url, action.title);
      continue;
    }
    const toggled = action.kind === 'choose' ? action.fields?.[0] : undefined;
    if (action.kind === 'choose' && !(toggled?.role && TOGGLED_ROLES.has(toggled.role))) continue;
    if (!opened.has(url.origin)) open(url, action.title);
    if (!opened.has(url.origin)) continue;
    lastActedAt = action.at;
    awaitingNavigation = true;
    if (toggled) {
      if (!toggled.secret && toggled.label) {
        act(url.origin, { do: 'click', role: toggled.role!, name: toggled.label });
      }
      continue;
    }
    if (action.kind === 'click') {
      if (action.role && action.label) {
        act(url.origin, { do: 'click', role: action.role, name: action.label });
      }
      continue;
    }
    // Clicking a submit button, or pressing Enter in its form, fires a
    // click on it just before the submit: that click is this step.
    const last = trace.at(-1);
    if (
      action.submitter &&
      last &&
      last.do === 'click' &&
      last.origin === url.origin &&
      last.role === action.submitter.role &&
      last.name === action.submitter.label
    ) {
      trace.pop();
    }
    for (const field of action.fields ?? []) {
      if (field.secret || !field.role || !TYPED_ROLES.has(field.role) || !field.label) continue;
      if (!field.value) continue;
      notePersonalText(sessionId, field.value, 'typed');
      act(url.origin, { do: 'type', role: field.role, name: field.label });
    }
    if (action.submitter) {
      act(url.origin, {
        do: 'click',
        role: action.submitter.role,
        name: action.submitter.label,
      });
    }
  }
  return trace;
}

/** Learns a site's map from what the user did there by hand, as from an agent's turn. */
export async function learnMapsFromBrowsing(
  sessionId: string,
  actions: ObservedAction[]
): Promise<LearnedSite[]> {
  if (!(await learnedMapsOn(sessionId))) return [];
  const trace = traceOfEpisode(sessionId, actions);
  return trace.length === 0 ? [] : learnTrace(sessionId, trace, true);
}

async function learnTrace(
  sessionId: string,
  trace: Entry[],
  browsed: boolean,
  read: { origin: string; path: string; title: string }[] = []
): Promise<LearnedSite[]> {
  const learned: LearnedSite[] = [];
  for (const origin of new Set([...trace, ...read].map((entry) => entry.origin))) {
    const entries = trace
      .filter((entry) => entry.origin === origin)
      .filter((entry, index, all) => index === 0 || !sameEntry(all[index - 1], entry));
    const signedIn = await siteLooksSignedIn(origin);
    const kindOf = (open: Extract<Entry, { do: 'open' }>) =>
      pageKind(origin, open.path, open.title || open.path, {
        signedIn,
        siteWords: (text) => inSiteVocabulary(origin, text),
      });
    const opens = entries.filter((entry) => entry.do === 'open');
    const kinds = new Map(opens.map((open) => [open, kindOf(open)]));
    const sections = [...new Map(opens.map((open) => [kinds.get(open)!.path, open])).values()].map(
      (open) => {
        const kind = kinds.get(open)!;
        return {
          id: sectionId(kind.path),
          title: kind.title,
          ...(kind.pattern ? { urlPattern: kind.path } : { url: kind.path }),
        };
      }
    );
    // A workflow starts where the agent opened a page, not with a click left
    // over from the page before.
    const walk = entries.slice(
      Math.max(
        0,
        entries.findIndex((entry) => entry.do === 'open')
      )
    );
    const steps =
      walk[0]?.do !== 'open'
        ? []
        : walk.map((entry) =>
            entry.do === 'open'
              ? {
                  section: sectionId(kinds.get(entry)!.path),
                  action: { do: 'open', url: kinds.get(entry)!.path },
                }
              : {
                  action: {
                    do: entry.do,
                    role: entry.role,
                    name: stepName(origin, entry.role, entry.name),
                    ...(entry.under
                      ? { under: inSiteVocabulary(origin, entry.under) ? entry.under : '{heading}' }
                      : {}),
                    ...(entry.do === 'type' ? { text: '{text}' } : {}),
                    // The key is from webPaneAct's fixed set, never the
                    // page's own words, so it's kept as-is like a role.
                    ...(entry.do === 'press' ? { key: entry.key } : {}),
                  },
                }
          );
    const lastOpen = opens.at(-1);
    const lastTitle = lastOpen && kinds.get(lastOpen)!.title;
    // One step after the opening page teaches nothing the section doesn't.
    // Without steps, reading the last kind of page opened is the task.
    const lastRead = read.filter((r) => r.origin === origin).at(-1);
    // The page may have been opened in an earlier turn, as when a chat asks
    // a second question about the page already showing.
    const readOpen =
      lastRead &&
      ([...opens].reverse().find((open) => open.path === lastRead.path) ?? {
        origin,
        do: 'open' as const,
        path: lastRead.path,
        title: lastRead.title,
      });
    const readKind = readOpen && (kinds.get(readOpen) ?? kindOf(readOpen));
    if (readKind && !sections.some((section) => section.id === sectionId(readKind.path)))
      sections.push({
        id: sectionId(readKind.path),
        title: readKind.title,
        ...(readKind.pattern ? { urlPattern: readKind.path } : { url: readKind.path }),
      });
    const workflows =
      steps.length >= 3
        ? [
            {
              id: `learned-${hash(JSON.stringify(steps.map(withoutHeading)))}`,
              title: lastTitle ? `Reach ${lastTitle}` : 'Steps that worked on this site',
              steps,
            },
          ]
        : readKind
          ? [
              {
                id: `learned-read-${hash(readKind.path)}`,
                title: `Read ${readKind.title}`,
                steps: [
                  {
                    section: sectionId(readKind.path),
                    action: { do: 'open', url: readKind.path },
                  },
                  { hint: READ_HINT },
                ],
              },
            ]
          : [];
    const input = { sections, workflows };
    const recall = getDisclosureBridge();
    if (recall && (await recall.containsRecalled(sessionId, JSON.stringify(input)))) continue;
    const { saved, repeated } = saveLearned(origin, input, sessionId, 'app_learned', {
      browsed,
      signedIn,
    });
    if (saved.sections + saved.workflows > 0)
      learned.push({
        origin,
        sections: saved.sections,
        workflows: saved.workflows,
        ...(repeated.length > 0 ? { repeated } : {}),
      });
  }
  return learned;
}

export function resetMapInductionForTests(): void {
  traces.clear();
  reads.clear();
}
