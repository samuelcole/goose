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

export function pointNudgeBlocks(): ContentBlock[] {
  return [{ type: 'text', text: NUDGE, annotations: { audience: ['assistant'] } }];
}

export function resetPointNudgeForTests(): void {
  turns.clear();
}
