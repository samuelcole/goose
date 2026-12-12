export type PaneUserActionKind =
  'click' | 'type' | 'scroll' | 'touch' | 'address' | 'back' | 'forward' | 'reload' | 'tool';

export interface PaneUserAction {
  kind: PaneUserActionKind;
  url?: string;
  tool?: string;
  at: number;
}

export function holdPaneForUser(_sessionId: string, _action: PaneUserAction): void {}

export function handPaneBack(_sessionId: string): void {}

export function paneHeldText(_sessionId: string, _toolName: string): string | null {
  return null;
}

export function resetPaneHoldForTests(): void {}
