// Context the app attaches to a prompt that describes the state of things
// (the saved site tools, the page open in the pane) rather than this message.
// goose keeps each prompt in the chat's history and sends the whole history
// with every request, so attaching an unchanged copy to every message only
// grows every later request. Each is attached again when its text changes,
// after goose compacts the chat, and after a prompt carrying it failed.
import type { ContentBlock } from '@agentclientprotocol/sdk/unstable';

const STANDING_URIS = new Set(['skink://site-tools', 'skink://web-pane/page']);

// History only grows, so a context that shrinks this much was compacted or
// summarized, and may have lost what was given. Dropped reasoning can shrink
// it a little between turns; that keeps what was given.
const SHRINK_MEANS_REWRITTEN = 0.75;

const givenBySession = new Map<string, Map<string, string>>();
const contextSizeBySession = new Map<string, number>();

export function onlyChangedStandingContext(
  sessionId: string,
  blocks: ContentBlock[]
): ContentBlock[] {
  const given = givenBySession.get(sessionId) ?? new Map<string, string>();
  givenBySession.set(sessionId, given);
  return blocks.filter((block) => {
    if (block.type !== 'resource' || !STANDING_URIS.has(block.resource.uri)) return true;
    const text = 'text' in block.resource ? block.resource.text : '';
    if (given.get(block.resource.uri) === text) return false;
    given.set(block.resource.uri, text);
    return true;
  });
}

export function forgetStandingContext(sessionId: string): void {
  givenBySession.delete(sessionId);
}

export function noteContextSize(sessionId: string, usedTokens: number): void {
  const previous = contextSizeBySession.get(sessionId);
  contextSizeBySession.set(sessionId, usedTokens);
  if (previous !== undefined && usedTokens < previous * SHRINK_MEANS_REWRITTEN) {
    forgetStandingContext(sessionId);
  }
}
