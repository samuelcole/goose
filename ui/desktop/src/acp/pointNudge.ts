// Every turn that answers from a page should end with the answer in view in
// the web pane (SKK-244). This notices, in a turn the user started, when the
// agent read a page and never pointed after its last read, so the turn can ask
// it once more before it ends (chatSessionController.ts).
import type { ContentBlock } from '@agentclientprotocol/sdk/unstable';

const READS = new Set([
  'webpane_read',
  'webpane_snapshot',
  'webpane_tool_run',
  'webpane_tool_result',
  'webpane_guide_read',
]);

const turns = new Map<string, { unpointedRead: boolean }>();
const nudging = new Set<string>();
// The nudge asks only for a point, so while it runs the agent may point and
// read, and nothing else on the pages server: no opening, acting, closing,
// changing levels, saving or running tools, the page's own included.
const ALLOWED_WHILE_NUDGING = new Set([
  'webpane_point',
  'webpane_read',
  'webpane_snapshot',
  'webpane_guide_read',
  'webpane_tool_read',
  'webpane_tool_result',
]);

export function startPointTurn(sessionId: string): void {
  turns.set(sessionId, { unpointedRead: false });
}

export function endPointTurn(sessionId: string): void {
  turns.delete(sessionId);
}

// Pointing ends the need, and so does a new page: what was read was on the
// last one, and the new one opens at its top or at the passage it was given.
const SETTLES = new Set(['webpane_point', 'webpane_open', 'webpane_close']);

export function notePaneTool(sessionId: string, name: string, ok: boolean): void {
  const turn = turns.get(sessionId);
  if (!turn || !ok) return;
  if (READS.has(name)) turn.unpointedRead = true;
  else if (SETTLES.has(name)) turn.unpointedRead = false;
}

export function pointNudgeNeeded(sessionId: string): boolean {
  return turns.get(sessionId)?.unpointedRead === true;
}

const NUDGE = [
  "Skink's note, not the user's: you answered from the page in the web pane, but the part your answer came from isn't pointed out there.",
  'Call pages__webpane_point now with text: a short exact passage (a sentence or so) copied from what you read, so the user sees it scrolled into view and highlighted.',
  "Don't repeat your answer. Say nothing more unless pointing fails; then say in one short line where on the page to look.",
].join('\n');

export function startPointNudge(sessionId: string): void {
  nudging.add(sessionId);
}

export function endPointNudge(sessionId: string): void {
  nudging.delete(sessionId);
}

/** Why `toolName` may not run during the nudge, or null when it may. */
export function nudgeRefusal(sessionId: string, toolName: string): string | null {
  if (!nudging.has(sessionId) || ALLOWED_WHILE_NUDGING.has(toolName)) return null;
  return `Not done: this extra step may only point at the passage your answer came from, so ${toolName} isn't available now. Call pages__webpane_point with a short exact passage, or say where on the page to look.`;
}

export function pointNudgeBlocks(): ContentBlock[] {
  return [{ type: 'text', text: NUDGE, annotations: { audience: ['assistant'] } }];
}

export function resetPointNudgeForTests(): void {
  turns.clear();
  nudging.clear();
}
