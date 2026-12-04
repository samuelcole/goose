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

export const LEVEL_NAMES: Record<ActingLevel, string> = {
  1: 'read',
  2: 'point',
  3: 'act with your OK',
  4: 'act on its own',
};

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
        ? `The user's ceiling there is ${ceiling}, and only the user can raise it: tell them the site can do this, and either ask them to raise the ceiling or tell them where to do it themselves.`
        : `You can move up with set_site_level, up to the user's ceiling of ${ceiling}.`;
    return {
      kind: 'refuse',
      text: `${tool} acts on ${origin}, which needs level 3 (${LEVEL_NAMES[3]}). You're at level ${level} (${LEVEL_NAMES[level]}) there. Nothing was sent. ${how}`,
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

export function hasApprovalPrompt(): boolean {
  return prompts.length > 0;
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
      text: `The user's ceiling for ${origin} is ${ceiling} (${LEVEL_NAMES[ceiling]}). Only the user can raise it: ask them to, beside the pane or in Settings. The level stays at ${from}.`,
      isError: true,
    };
  }
  if (to === from) return { text: `Already at level ${to} (${LEVEL_NAMES[to]}) on ${origin}.` };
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
  return { text: `Now at level ${to} (${LEVEL_NAMES[to]}) on ${origin}. The user can undo this.` };
}

export function resetActionGateForTests(): void {
  prompts = [];
  promptCounter = 0;
}
