// The level gate: app code, never the model, decides whether a site's tool
// call runs, waits for the user's OK, or is refused (distro/web-panes.md,
// "Acting levels"). A tool's level comes from its MCP annotations, which are
// the site's own claims, read with MCP's defaults: only `readOnlyHint: true`
// is reading, and an acting tool is destructive unless it says
// `destructiveHint: false`. Destructive calls always ask, at every level.
import type { PagesIpcResult } from './pagesIpc';
import {
  asksBeforeRaising,
  ceilingFor,
  changeLevel,
  currentLevel,
  type ActingLevel,
} from './siteLevels';

export type ActionClass = 'read' | 'act' | 'destructive';
export type ApprovalAnswer = 'yes' | 'no' | 'talk' | 'stopped';

export interface ProposedAction {
  tool: string;
  args: Record<string, unknown>;
  destructive: boolean;
}

interface PromptBase {
  id: string;
  sessionId: string;
  origin: string;
  answer: (choice: Exclude<ApprovalAnswer, 'stopped'>) => void;
}

export type ApprovalPrompt =
  | (PromptBase & { kind: 'actions'; actions: ProposedAction[] })
  | (PromptBase & { kind: 'level'; from: ActingLevel; to: ActingLevel; reason: string });

type PromptRequest =
  | { kind: 'actions'; sessionId: string; origin: string; actions: ProposedAction[] }
  | {
      kind: 'level';
      sessionId: string;
      origin: string;
      from: ActingLevel;
      to: ActingLevel;
      reason: string;
    };

// What the agent calls each level, in set_site_level and in everything the gate
// tells it. People don't think in level numbers, and the agent repeats what
// it's told, so numbers never leave the app.
export const LEVEL_NAMES: Record<ActingLevel, string> = {
  1: 'guide',
  2: 'point',
  3: 'act_with_ok',
  4: 'act_on_own',
};

const LEVEL_WORDS: Record<ActingLevel, string> = {
  1: 'only guide the user',
  2: 'point at things',
  3: "act with the user's OK",
  4: 'act on its own',
};

export function levelFromName(name: unknown): ActingLevel | undefined {
  const found = Object.entries(LEVEL_NAMES).find(([, value]) => value === name);
  return found ? (Number(found[0]) as ActingLevel) : undefined;
}

/** How the agent should put a level to the user: plain words, never a number. */
export function levelWords(level: ActingLevel): string {
  return `"${LEVEL_WORDS[level]}" (${LEVEL_NAMES[level]})`;
}

const PLAIN_WORDS =
  'When you tell the user about this, use plain words like these, never level numbers.';

// Paying, posting publicly, sending to people and deleting always ask
// (distro/web-panes.md, "Acting levels"). This check is fixed in the app: a
// site's annotations, the agent's judgment and site guides can only add to it.
// "Publish" isn't here, because on some sites it only makes a private link.
const CONSEQUENTIAL_NAME =
  /\b(pay\w*|buy|purchase|checkout|check out|(?:place|confirm|complete|submit) (?:an |your |the |my )?order|order now|donate|subscribe|send|post|repost|tweet|retweet|reply|comment|share|transfer|book now|delete|remove|discard|trash|erase|destroy)\b/i;
// A tool name starting with one of these does it.
const CONSEQUENTIAL_VERBS = new Set([
  'pay',
  'buy',
  'purchase',
  'checkout',
  'donate',
  'subscribe',
  'send',
  'post',
  'repost',
  'tweet',
  'retweet',
  'reply',
  'comment',
  'share',
  'transfer',
  'delete',
  'remove',
  'discard',
  'trash',
  'erase',
  'destroy',
]);
// A tool name starting with one of these makes or submits whatever follows.
const MAKING_VERBS = new Set([
  'create',
  'add',
  'make',
  'submit',
  'place',
  'confirm',
  'complete',
  'bulk',
]);
const CONSEQUENTIAL_THINGS = new Set([
  ...CONSEQUENTIAL_VERBS,
  'payment',
  'order',
  'donation',
  'message',
]);

/** Whether a page element's name says it pays, posts, sends or deletes. */
export function looksConsequential(name: string): boolean {
  return CONSEQUENTIAL_NAME.test(name);
}

function singular(word: string): string {
  return word.length > 3 && word.endsWith('s') && !word.endsWith('ss') ? word.slice(0, -1) : word;
}

// Judged from how the name starts, so payment_status or retrieve_post stays a
// read while create_posts or make_payment doesn't.
function toolDoesConsequentialThing(tool: string): boolean {
  const words = tool
    .replace(/([a-z])([A-Z])/g, '$1_$2')
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter(Boolean)
    .map(singular);
  const [first, ...rest] = words;
  if (!first) return false;
  if (CONSEQUENTIAL_VERBS.has(first) || (first === 'check' && rest[0] === 'out')) return true;
  return MAKING_VERBS.has(first) && rest.some((word) => CONSEQUENTIAL_THINGS.has(word));
}

export function classifyTool(
  annotations: Record<string, unknown> | undefined,
  tool = ''
): ActionClass {
  if (toolDoesConsequentialThing(tool)) return 'destructive';
  if (!annotations || annotations.destructiveHint === true) return 'destructive';
  if (annotations.readOnlyHint === true) return 'read';
  return annotations.destructiveHint === false ? 'act' : 'destructive';
}

export type GateDecision = { kind: 'run' } | { kind: 'ask' } | { kind: 'refuse'; text: string };

export function decide(
  sessionId: string,
  origin: string,
  tool: string,
  annotations: Record<string, unknown> | undefined
): GateDecision {
  const action = classifyTool(annotations, tool);
  if (action === 'read') return { kind: 'run' };
  const level = currentLevel(sessionId, origin);
  if (level < 3) {
    const ceiling = ceilingFor(origin);
    const how =
      ceiling < 3
        ? `The user allows at most ${levelWords(ceiling)} there, and only they can change that: tell them the site can do this, and either ask them to allow more or tell them where to do it themselves.`
        : `You can move up with set_site_level, as far as ${levelWords(ceiling)}, which is the most the user allows there.`;
    return {
      kind: 'refuse',
      text: `${tool} acts on ${origin}, which needs ${levelWords(3)}. You're set to ${levelWords(level)} there. Nothing was sent. ${how} ${PLAIN_WORDS}`,
    };
  }
  if (action === 'destructive' || level === 3) return { kind: 'ask' };
  return { kind: 'run' };
}

export const ANSWER_RESULTS: Record<Exclude<ApprovalAnswer, 'yes'>, PagesIpcResult> = {
  no: { text: 'The user said no. Nothing was done.', isError: true },
  talk: {
    text: "The user wants to talk this over first. Nothing was done. Ask them what they'd like changed, then propose again.",
    isError: true,
  },
  stopped: { text: 'The user stopped this before it finished.', isError: true },
};

let prompts: ApprovalPrompt[] = [];
let promptCounter = 0;
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) listener();
}

export function subscribeToApprovals(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The oldest open question for this chat: they're answered in the order they were asked. */
export function getApprovalPrompt(sessionId: string): ApprovalPrompt | null {
  return prompts.find((prompt) => prompt.sessionId === sessionId) ?? null;
}

/** An answer binds to exactly what this prompt showed; withdrawing it grants nothing. */
export function askApproval(request: PromptRequest): {
  answer: Promise<ApprovalAnswer>;
  withdraw: () => void;
} {
  let settle: (choice: ApprovalAnswer) => void = () => {};
  const answer = new Promise<ApprovalAnswer>((resolve) => {
    let answered = false;
    settle = (choice) => {
      if (answered) return;
      answered = true;
      prompts = prompts.filter((prompt) => prompt.id !== id);
      notify();
      resolve(choice);
    };
  });
  const id = `approval-${++promptCounter}`;
  prompts = [...prompts, { ...request, id, answer: (choice) => settle(choice) } as ApprovalPrompt];
  notify();
  return { answer, withdraw: () => settle('stopped') };
}

/** The agent's set_site_level: under the ceiling only, and moving up asks first unless the user said it needn't. */
export async function requestLevel(
  sessionId: string,
  origin: string,
  to: ActingLevel,
  reason: string,
  onAsk?: (withdraw: () => void) => void
): Promise<PagesIpcResult> {
  const ceiling = ceilingFor(origin);
  const from = currentLevel(sessionId, origin);
  if (to > ceiling) {
    return {
      text: `The most the user allows on ${origin} is ${levelWords(ceiling)}. Only they can allow more: ask them to, beside the pane or in Settings. You stay at ${levelWords(from)}. ${PLAIN_WORDS}`,
      isError: true,
    };
  }
  if (to === from) return { text: `Already set to ${levelWords(to)} on ${origin}.` };
  if (to > from && asksBeforeRaising(origin)) {
    const { answer, withdraw } = askApproval({
      kind: 'level',
      sessionId,
      origin,
      from,
      to,
      reason,
    });
    onAsk?.(withdraw);
    const choice = await answer;
    if (choice !== 'yes') return ANSWER_RESULTS[choice];
  }
  changeLevel(sessionId, origin, to, 'agent', reason);
  return {
    text: `Now set to ${levelWords(to)} on ${origin}. The user can undo this. ${PLAIN_WORDS}`,
  };
}

export function resetActionGateForTests(): void {
  prompts = [];
  promptCounter = 0;
}
