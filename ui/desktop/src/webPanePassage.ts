// Finds the element on a page that holds a passage the agent quoted, so the
// pane can scroll to it and highlight it. It runs inside the page, in a script
// world of its own (webPaneInspect.ts), so it must stay self-contained: no
// imports, no helpers outside the function.

/**
 * The element holding `passage`, matched ignoring case, whitespace, and the
 * curly or straight form of quotes and dashes, or null. An ellipsis in the
 * passage means the agent shortened it: the part before it is enough.
 */
export function findPassage(doc: typeof document, passage: string): Element | null {
  const MIN_CHARS = 4;
  // How much longer than the match the element may be before the element
  // where the match starts is shown instead: a whole section is no pointer.
  const MAX_SPREAD = 3;
  const MAX_ELEMENT_CHARS = 600;

  const fold = (text: string): string =>
    text
      .toLowerCase()
      .replace(/[‘’‚′`]/g, "'")
      .replace(/[“”„″]/g, '"')
      .replace(/[‐-―−]/g, '-')
      .replace(/\s+/g, '');

  const pieces = passage.split(/…|\.\.\./).map(fold);
  const needle = pieces.find((piece) => piece.length >= MIN_CHARS) ?? '';
  if (!needle || !doc.body) return null;

  const skipped = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE']);
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const parent = node.parentElement;
      if (!parent || skipped.has(parent.tagName)) return NodeFilter.FILTER_REJECT;
      if (typeof parent.checkVisibility === 'function' && !parent.checkVisibility()) {
        return NodeFilter.FILTER_REJECT;
      }
      return NodeFilter.FILTER_ACCEPT;
    },
  });

  // The folded text of every text node, end to end, and where each starts.
  const nodes: Text[] = [];
  const starts: number[] = [];
  let haystack = '';
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const folded = fold(node.nodeValue ?? '');
    if (!folded) continue;
    nodes.push(node as Text);
    starts.push(haystack.length);
    haystack += folded;
  }

  const at = haystack.indexOf(needle);
  if (at < 0) return null;
  const nodeAt = (offset: number): Text => {
    let index = 0;
    while (index + 1 < starts.length && starts[index + 1] <= offset) index++;
    return nodes[index];
  };
  const first = nodeAt(at);
  const last = nodeAt(at + needle.length - 1);

  const range = doc.createRange();
  range.setStartBefore(first);
  range.setEndAfter(last);
  const common = range.commonAncestorContainer;
  const shared = common.nodeType === Node.ELEMENT_NODE ? (common as Element) : common.parentElement;
  const limit = Math.max(MAX_ELEMENT_CHARS, needle.length * MAX_SPREAD);
  if (shared && shared !== doc.body && fold(shared.textContent ?? '').length <= limit) {
    return shared;
  }
  return first.parentElement;
}

/** findPassage as a script expression for the page's own script world. */
export function findPassageScript(passage: string): string {
  return `(${findPassage.toString()})(document, ${JSON.stringify(passage)})`;
}
