// Parses and hides the hidden-turn reply's own-audience markup (SKK-57,
// see learnFromBrowsing.ts): a `<skink-learned>...</skink-learned>` block the
// agent is instructed to open every hidden turn with. It's never meant for
// the user, so it's stripped from assistant text everywhere that text
// renders (types/message.ts's getTextAndImageContent), including a partial
// open tag while it's still streaming in.

const OPEN_TAG = '<skink-learned>';
const CLOSE_TAG = '</skink-learned>';

/**
 * The text inside the first complete `<skink-learned>...</skink-learned>`
 * block, trimmed; null if there is none yet (not present, or still
 * streaming and not yet closed) or if it's empty.
 */
export function extractSkinkLearned(text: string): string | null {
  const start = text.indexOf(OPEN_TAG);
  if (start === -1) return null;
  const end = text.indexOf(CLOSE_TAG, start + OPEN_TAG.length);
  if (end === -1) return null;
  const inner = text.slice(start + OPEN_TAG.length, end).trim();
  return inner.length > 0 ? inner : null;
}

/**
 * Removes every complete `<skink-learned>...</skink-learned>` block, any
 * open tag left dangling with no close yet, and a partial open tag at the
 * very end of the string (the tag arriving character by character while
 * streaming).
 */
export function stripSkinkLearned(text: string): string {
  let result = text.replace(/<skink-learned>[\s\S]*?<\/skink-learned>/g, '');
  result = result.replace(/<skink-learned>[\s\S]*$/, '');
  for (let length = OPEN_TAG.length - 1; length > 0; length -= 1) {
    const prefix = OPEN_TAG.slice(0, length);
    if (result.endsWith(prefix)) {
      result = result.slice(0, -prefix.length);
      break;
    }
  }
  return result;
}

/** True if stripping would change `text`: it carries this markup, complete
 * or not. Used to decide whether a message that renders empty was ever
 * meant to carry it, rather than hiding every incidentally empty assistant
 * message. */
export function hasSkinkLearnedMarkup(text: string): boolean {
  return stripSkinkLearned(text) !== text;
}
