import type { PaneInputKind } from '../webPaneMain';

// Once the user uses the web pane themselves, it's theirs until their next
// message reaches the agent: the agent may still read it, but nothing it does
// may move or change it and pull the user away from what they're doing. Hidden
// turns the app starts (learning, distilling) don't hand it back; only the user
// speaking does.

export type PaneUserActionKind = PaneInputKind | 'tool';

export interface PaneUserAction {
  kind: PaneUserActionKind;
  /** The page's origin and path, never its query: it reaches the model. */
  url?: string;
  tool?: string;
  at: number;
}

export type DriveReason = 'turn' | 'steer' | 'approval';

const held = new Map<string, PaneUserAction>();
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) listener();
}

export function subscribeToPaneControl(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function letAgentDrivePane(sessionId: string, _why: DriveReason): void {
  held.delete(sessionId);
  notify();
}

export function takePaneFromAgent(sessionId: string, action: PaneUserAction): void {
  held.set(sessionId, action);
  notify();
}

export function endAgentTurnOnPane(_sessionId: string): void {}

export function agentMayDrivePane(sessionId: string): boolean {
  return !held.has(sessionId);
}

function whatTheUserDid(action: PaneUserAction): string {
  const page = action.url ? ` ${action.url}` : '';
  const on = action.url ? ` on${page}` : '';
  switch (action.kind) {
    case 'click':
      return `clicked${on}`;
    case 'type':
      return `typed${action.url ? ` into${page}` : ''}`;
    case 'scroll':
      return `scrolled${action.url ? ` the page${page}` : ''}`;
    case 'touch':
      return `touched${on}`;
    case 'address':
      return `went to an address themselves${action.url ? `,${page}` : ''}`;
    case 'back':
      return `went back${action.url ? ` from${page}` : ''}`;
    case 'forward':
      return `went forward${action.url ? ` from${page}` : ''}`;
    case 'reload':
      return `reloaded${page || ' the page'}`;
    case 'tool':
      return `ran ${action.tool ?? 'a tool'} from the pane's toolbar${on}`;
  }
}

function howLongAgo(at: number): string {
  const seconds = Math.max(0, Math.round((Date.now() - at) / 1000));
  if (seconds < 2) return 'just now';
  if (seconds < 90) return `${seconds} seconds ago`;
  return `${Math.round(seconds / 60)} minutes ago`;
}

/**
 * What the agent is told when `toolName` would move or change a pane the
 * user holds, or null when the pane is the agent's to use.
 */
export function paneRefusalText(sessionId: string, toolName: string): string | null {
  const action = held.get(sessionId);
  if (!action) return null;
  return [
    `Not done: ${toolName} was stopped because the user is using the web pane themselves.`,
    `The user ${whatTheUserDid(action)} ${howLongAgo(action.at)}, so the pane is theirs until they send their next message or say yes to one of your actions; changing it now would pull them away from what they're looking at.`,
    `Don't retry ${toolName} or any other tool that opens, changes, points at or closes the pane in this turn. webpane_read and webpane_snapshot still work, if the page they're on helps.`,
    'Finish in the chat instead: tell the user what you would open or do next, or ask whether they want you to.',
  ].join(' ');
}

export function resetPaneControlForTests(): void {
  held.clear();
}
