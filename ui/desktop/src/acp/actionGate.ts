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
import { letAgentDrivePane } from './paneControl';

export type ActionClass = 'read' | 'act' | 'destructive';
export type ApprovalAnswer = 'yes' | 'no' | 'talk' | 'stopped';

// Why an action always asks, named for the user rather than left as a single
// "may pay, post, send or delete" (SKK-69): the agent's or the site's own
// claim that it may pay, post, send or delete; that the click sends a form;
// that it's near a password, card or payment field; that typed text has a
// line break, which can send; or that the app couldn't check the page first.
// Empty means it doesn't always ask. More than one reason can apply; the card
// may show one or name them all, but never a wrong one.
export type AlwaysAsksReason = 'agent' | 'site' | 'form' | 'sensitive' | 'lineBreak' | 'unchecked';

export interface ProposedAction {
  tool: string;
  args: Record<string, unknown>;
  alwaysAsks: AlwaysAsksReason[];
  // One of the agent's own tools for the site, with the agent's own words for
  // what it does. Shown to the user; never what decides.
  yours?: boolean;
  description?: string;
}

// 'always' is a yes that also covers later calls to the same tool, as it was
// shown. Only a card that offers it can grant it; anywhere else it's a yes.
export type ApprovalChoice = Exclude<ApprovalAnswer, 'stopped'> | 'always';

interface PromptBase {
  id: string;
  sessionId: string;
  origin: string;
  answer: (choice: ApprovalChoice) => void;
}

export type ApprovalPrompt =
  | (PromptBase & { kind: 'actions'; actions: ProposedAction[]; offersAlways?: boolean })
  | (PromptBase & { kind: 'level'; from: ActingLevel; to: ActingLevel; reason: string });

type PromptRequest =
  | {
      kind: 'actions';
      sessionId: string;
      origin: string;
      actions: ProposedAction[];
      offersAlways?: boolean;
    }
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
  3: 'act_with_ok',
  4: 'act_on_own',
};

const LEVEL_WORDS: Record<ActingLevel, string> = {
  1: 'guide the user and point at things',
  3: "act with the user's OK",
  4: 'act on its own',
};

// "point" was a level of its own; the agent's maps and memories may still say it.
const FORMER_NAMES: Record<string, ActingLevel> = { point: 1 };

export function levelFromName(name: unknown): ActingLevel | undefined {
  if (typeof name === 'string' && name in FORMER_NAMES) return FORMER_NAMES[name];
  const found = Object.entries(LEVEL_NAMES).find(([, value]) => value === name);
  return found ? (Number(found[0]) as ActingLevel) : undefined;
}

/** How the agent should put a level to the user: plain words, never a number. */
export function levelWords(level: ActingLevel): string {
  return `"${LEVEL_WORDS[level]}" (${LEVEL_NAMES[level]})`;
}

const PLAIN_WORDS =
  'When you tell the user about this, use plain words like these, never level numbers.';

export function classifyTool(annotations: Record<string, unknown> | undefined): ActionClass {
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
  const action = classifyTool(annotations);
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

export type UserRunRefusal = 'limit' | 'confirm';

/**
 * The gate for the user running one of their agent-made tools themselves
 * (distro/web-panes.md, "Running your tools yourself"). Pressing Run is the
 * yes for that one call, so nothing more is asked, but the user's own limit
 * for the site still holds, and a tool that may change things needs the
 * user's confirmation too. The agent's level in the chat is the agent's, not
 * the user's, so it doesn't count.
 */
export function decideUserRun(
  origin: string,
  annotations: Record<string, unknown> | undefined,
  confirmed: boolean
): { kind: 'run' } | { kind: 'refuse'; reason: UserRunRefusal } {
  if (ceilingFor(origin) < 3) return { kind: 'refuse', reason: 'limit' };
  if (classifyTool(annotations) === 'destructive' && !confirmed) {
    return { kind: 'refuse', reason: 'confirm' };
  }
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

export function sessionsWithApprovals(): string[] {
  return prompts.map((prompt) => prompt.sessionId);
}

/**
 * An answer binds to exactly what this prompt showed; withdrawing it grants
 * nothing. `always()` says whether a yes was the user's "don't ask again".
 */
export function askApproval(request: PromptRequest): {
  answer: Promise<ApprovalAnswer>;
  withdraw: () => void;
  always: () => boolean;
} {
  let settle: (choice: ApprovalAnswer | 'always') => void = () => {};
  let always = false;
  const offersAlways = request.kind === 'actions' && request.offersAlways === true;
  const answer = new Promise<ApprovalAnswer>((resolve) => {
    let answered = false;
    settle = (choice) => {
      if (answered) return;
      answered = true;
      always = choice === 'always' && offersAlways;
      const settled: ApprovalAnswer = choice === 'always' ? 'yes' : choice;
      prompts = prompts.filter((prompt) => prompt.id !== id);
      // Saying yes in the chat is using the chat: the agent may drive the pane again.
      if (settled === 'yes') letAgentDrivePane(request.sessionId, 'approval');
      notify();
      resolve(settled);
    };
  });
  const id = `approval-${++promptCounter}`;
  prompts = [...prompts, { ...request, id, answer: (choice) => settle(choice) } as ApprovalPrompt];
  notify();
  return { answer, withdraw: () => settle('stopped'), always: () => always };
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
