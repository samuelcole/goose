// Parses and hides the hidden-turn reply's own-audience markup (SKK-57,
// see learnFromBrowsing.ts): a `<skink-learned>...</skink-learned>` block the
// agent is instructed to open every hidden turn with. It's never meant for
// the user, so it's stripped from assistant text everywhere that text
// renders (types/message.ts's getTextAndImageContent), including a partial
// open tag while it's still streaming in. Only a block at the very start of
// the message (after leading whitespace) is ever stripped: that's the only
// place a hidden-turn reply puts it, so a tag written mid-message, in a code
// block, or anywhere else in ordinary text stays visible.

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
 * Removes a `<skink-learned>...</skink-learned>` block, or an open tag left
 * dangling with no close yet, only when it starts the message (after
 * leading whitespace). While the tag is still streaming in character by
 * character, the partial open tag is stripped the same way, but only when
 * the whole text so far (again after leading whitespace) is itself a prefix
 * of the open tag: that's streaming at the very start, not a fragment that
 * happens to appear later in an otherwise ordinary message.
 */
export function stripSkinkLearned(text: string): string {
  const leadingWhitespace = text.match(/^\s*/)?.[0] ?? '';
  const rest = text.slice(leadingWhitespace.length);

  if (rest.startsWith(OPEN_TAG)) {
    const closeIndex = rest.indexOf(CLOSE_TAG, OPEN_TAG.length);
    if (closeIndex === -1) return leadingWhitespace;
    return leadingWhitespace + rest.slice(closeIndex + CLOSE_TAG.length);
  }

  for (let length = OPEN_TAG.length - 1; length > 0; length -= 1) {
    if (rest === OPEN_TAG.slice(0, length)) {
      return leadingWhitespace;
    }
  }

  return text;
}

/** True if stripping would change `text`: it carries this markup, complete
 * or not. Used to decide whether a message that renders empty was ever
 * meant to carry it, rather than hiding every incidentally empty assistant
 * message. */
export function hasSkinkLearnedMarkup(text: string): boolean {
  return stripSkinkLearned(text) !== text;
}
