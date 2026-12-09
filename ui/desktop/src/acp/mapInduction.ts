// Learning a site's map from what actually ran, once a turn has finished,
// instead of asking the agent to write one mid-task. The app already sees
// every page the agent opens and every click and keystroke it makes, so
// it records them in order here and, when the turn completes, saves the
// pages as sections and the steps as a workflow. No model call is involved,
// and a failed or stopped turn teaches nothing. Typed text is kept only as a
// {placeholder}, and everything passes the leak check in mapPrivacy.ts.
import { getTextAndImageContent, type Message } from '../types/message';
import { getDisclosureBridge } from '../skink/memory/disclosureGuard';
import {
  inSiteVocabulary,
  learnedMapsOn,
  noteActionRan,
  notePersonalText,
  saveLearned,
} from './agentMaps';
import { isBotCheck } from './botCheck';

type Entry =
  | { origin: string; do: 'open'; path: string; title: string }
  | { origin: string; do: 'click' | 'type'; role: string; name: string; under?: string };

export interface TracedAction {
  do: 'click' | 'type';
  role: string;
  name: string;
  under?: string;
  text?: string;
}

const MAX_ENTRIES = 60;
const traces = new Map<string, Entry[]>();

function push(sessionId: string, entry: Entry): void {
  const trace = traces.get(sessionId) ?? [];
  if (trace.length < MAX_ENTRIES) trace.push(entry);
  traces.set(sessionId, trace);
}

export function startMapTurn(sessionId: string, message: Message): void {
  traces.delete(sessionId);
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

/** A click or typing that ran on the page. */
export function traceAction(sessionId: string, origin: string, action: TracedAction): void {
  if (action.do === 'type' && action.text) notePersonalText(sessionId, action.text, 'typed');
  noteActionRan(sessionId, origin, { do: action.do, role: action.role, name: action.name });
  push(sessionId, {
    origin,
    do: action.do,
    role: action.role,
    name: action.name,
    ...(action.under ? { under: action.under } : {}),
  });
}

export function discardMapTurn(sessionId: string): void {
  traces.delete(sessionId);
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
  if (a.do === 'open' && b.do === 'open') return a.path === b.path;
  return (
    a.do === b.do && a.do !== 'open' && b.do !== 'open' && a.role === b.role && a.name === b.name
  );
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
  traces.delete(sessionId);
  if (trace.length === 0 || !(await learnedMapsOn(sessionId))) return [];
  const learned: LearnedSite[] = [];
  for (const origin of new Set(trace.map((entry) => entry.origin))) {
    const entries = trace
      .filter((entry) => entry.origin === origin)
      .filter((entry, index, all) => index === 0 || !sameEntry(all[index - 1], entry));
    const opens = entries.filter((entry) => entry.do === 'open');
    const sections = [...new Map(opens.map((open) => [open.path, open])).values()].map((open) => ({
      id: sectionId(open.path),
      title: open.title || open.path,
      url: open.path,
    }));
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
              ? { section: sectionId(entry.path), action: { do: 'open', url: entry.path } }
              : {
                  action: {
                    do: entry.do,
                    role: entry.role,
                    name: stepName(origin, entry.role, entry.name),
                    ...(entry.under
                      ? { under: inSiteVocabulary(origin, entry.under) ? entry.under : '{heading}' }
                      : {}),
                    ...(entry.do === 'type' ? { text: '{text}' } : {}),
                  },
                }
          );
    const lastTitle = opens.at(-1)?.title;
    // One step after the opening page teaches nothing the section doesn't.
    const workflows =
      steps.length >= 3
        ? [
            {
              id: `learned-${hash(JSON.stringify(steps))}`,
              title: lastTitle ? `Reach ${lastTitle}` : 'Steps that worked on this site',
              steps,
            },
          ]
        : [];
    const input = { sections, workflows };
    const recall = getDisclosureBridge();
    if (recall && (await recall.containsRecalled(sessionId, JSON.stringify(input)))) continue;
    const { saved, repeated } = saveLearned(origin, input, sessionId);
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
}
