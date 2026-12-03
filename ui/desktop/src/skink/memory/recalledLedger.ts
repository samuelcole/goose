// What each chat has been given from memory, kept in the main process so the
// pages server can refuse to hand recalled text to a page or fragment. Recall
// results reach the agent only; a page receiving them would be a disclosure
// the user never agreed to.

const MAX_TEXTS_PER_SESSION = 200;

const recalledBySession = new Map<string, string[]>();

export function noteRecalled(sessionId: string, contents: readonly string[]): void {
  if (contents.length === 0) return;
  const texts = recalledBySession.get(sessionId) ?? [];
  for (const content of contents) {
    if (!texts.includes(content)) texts.push(content);
  }
  if (texts.length > MAX_TEXTS_PER_SESSION) {
    texts.splice(0, texts.length - MAX_TEXTS_PER_SESSION);
  }
  recalledBySession.set(sessionId, texts);
}

export function recalledTexts(sessionId: string): readonly string[] {
  return recalledBySession.get(sessionId) ?? [];
}

export function forgetSession(sessionId: string): void {
  recalledBySession.delete(sessionId);
}

export function resetRecalledLedgerForTests(): void {
  recalledBySession.clear();
}
