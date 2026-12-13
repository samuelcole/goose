import type { PaneInputKind } from '../webPaneMain';

// The one switch for whether the agent may drive the web pane: open, change,
// point at or close it. Off by default. The user's own turn turns it on: a
// message sent or steered in, a Yes on one of the agent's approval cards
// during that turn, or the user handing the pane back (handPaneBack.ts). The user using the pane turns it off, and so does the
// turn ending. Reading the pane never needs it. Hidden and scheduled turns
// never turn it on by themselves: one that needs the pane must ask through
// letAgentDrivePane with a reason of its own. It gates the tools that change
// the pane, and the pane shows a frame while it's on (WebPanePanel).

export type PaneUserActionKind = PaneInputKind | 'tool';

export interface PaneUserAction {
  kind: PaneUserActionKind;
  /** The page's origin and path, never its query: it reaches the model. */
  url?: string;
  tool?: string;
  at: number;
}

export type DriveReason = 'turn' | 'steer' | 'approval' | 'handBack';

type PaneControl =
  { agentDrives: true; why: DriveReason } | { agentDrives: false; takenBy?: PaneUserAction };

const controls = new Map<string, PaneControl>();
// Chats with a turn the user started running. A steer or a Yes turns the
// switch back on only inside one: a Yes in a hidden turn is still the
// hidden turn's.
const userTurns = new Set<string>();
const listeners = new Set<() => void>();

function setControl(sessionId: string, control: PaneControl): void {
  controls.set(sessionId, control);
  for (const listener of listeners) listener();
}

export function subscribeToPaneControl(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function letAgentDrivePane(sessionId: string, why: DriveReason): void {
  if (why === 'turn') userTurns.add(sessionId);
  else if (!userTurns.has(sessionId)) return;
  setControl(sessionId, { agentDrives: true, why });
}

export function takePaneFromAgent(sessionId: string, action: PaneUserAction): void {
  setControl(sessionId, { agentDrives: false, takenBy: action });
}

export function endAgentTurnOnPane(sessionId: string): void {
  userTurns.delete(sessionId);
  setControl(sessionId, { agentDrives: false });
}

/** The user took the pane during a turn they started, so they can hand it back. */
export function canHandPaneBack(sessionId: string): boolean {
  const control = controls.get(sessionId);
  return userTurns.has(sessionId) && control?.agentDrives === false && !!control.takenBy;
}

export function agentMayDrivePane(sessionId: string): boolean {
  return controls.get(sessionId)?.agentDrives === true;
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
 * What the agent is told when `toolName` would open, change, point at or
 * close the pane while the switch is off, or null when the agent may drive.
 */
export function paneRefusalText(sessionId: string, toolName: string): string | null {
  const control = controls.get(sessionId);
  if (control?.agentDrives) return null;
  const takenBy = control?.takenBy;
  if (!takenBy) {
    return [
      `Not done: ${toolName} was stopped because the agent may only open, change, point at or close the web pane during a turn the user started, and this isn't one.`,
      'Leave the pane as it is. webpane_read and webpane_snapshot still work, if the page in it helps.',
    ].join(' ');
  }
  // A hand-back or a Yes gives the pane back only inside a turn the user started.
  const waysBack = userTurns.has(sessionId)
    ? 'they hand it back, send their next message or say yes to one of your actions'
    : 'they send their next message';
  return [
    `Not done: ${toolName} was stopped because the user is using the web pane themselves.`,
    `The user ${whatTheUserDid(takenBy)} ${howLongAgo(takenBy.at)}, so the pane is theirs until ${waysBack}; changing it now would pull them away from what they're looking at.`,
    `Don't retry ${toolName} or any other tool that opens, changes, points at or closes the pane in this turn. webpane_read and webpane_snapshot still work, if the page they're on helps.`,
    'Finish in the chat instead: tell the user what you would open or do next, or ask whether they want you to.',
  ].join(' ');
}

export function resetPaneControlForTests(): void {
  controls.clear();
  userTurns.clear();
}
