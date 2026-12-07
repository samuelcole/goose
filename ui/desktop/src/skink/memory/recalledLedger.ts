// What each chat has been given from memory, kept in the main process so the
// pages server can refuse to hand recalled text to a page or fragment. Recall
// results reach the agent only; a page receiving them would be a disclosure
// the user never agreed to.

// Enough for 40 of the agent's largest recalls (AGENT_RECALL_LIMITS), so text
// the agent was given stays refused to pages for a long chat.
const MAX_RECALLED_PER_SESSION = 400;
const MAX_TYPED_PER_SESSION = 200;

const recalledBySession = new Map<string, string[]>();

export function noteRecalled(sessionId: string, contents: readonly string[]): void {
  if (contents.length === 0) return;
  const texts = recalledBySession.get(sessionId) ?? [];
  for (const content of contents) {
    if (!texts.includes(content)) texts.push(content);
  }
  if (texts.length > MAX_RECALLED_PER_SESSION) {
    texts.splice(0, texts.length - MAX_RECALLED_PER_SESSION);
  }
  recalledBySession.set(sessionId, texts);
}

export function recalledTexts(sessionId: string): readonly string[] {
  return recalledBySession.get(sessionId) ?? [];
}

// What you typed in each chat. Text you supplied yourself isn't a disclosure of
// memory, even when a memory happens to contain it (an address you opened in
// an earlier chat and typed again).
const typedBySession = new Map<string, string[]>();

export function noteTyped(sessionId: string, text: string): void {
  if (!text.trim()) return;
  const texts = typedBySession.get(sessionId) ?? [];
  if (!texts.includes(text)) texts.push(text);
  if (texts.length > MAX_TYPED_PER_SESSION) {
    texts.splice(0, texts.length - MAX_TYPED_PER_SESSION);
  }
  typedBySession.set(sessionId, texts);
}

export function typedTexts(sessionId: string): readonly string[] {
  return typedBySession.get(sessionId) ?? [];
}

export function resetRecalledLedgerForTests(): void {
  recalledBySession.clear();
  typedBySession.clear();
}
