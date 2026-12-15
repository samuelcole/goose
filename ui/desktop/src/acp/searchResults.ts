// A Google results page opens with an AI Overview: an answer of Google's own,
// with only source chips for citations. Small models read it, answer from it
// and stop on the results page, so the user never sees where the answer came
// from. The agent's copy of the page leaves the overview out; the pane still
// shows it to the user.
//
// The overview has no stable markup, only its heading. It runs until the next
// section of results (or, in the outline, until its container closes). When
// the end can't be found, the page is left whole rather than cut short.

const OVERVIEW_LEFT_OUT = "[Google's AI Overview was here, left out.]";

// Matches www.google.com, google.co.uk and the like, but not maps.google.com.
const GOOGLE_HOST = /^(www\.)?google\.[a-z]{2,3}(\.[a-z]{2})?$/i;

export function isSearchResultsPage(url: string): boolean {
  try {
    const parsed = new URL(url);
    return (
      GOOGLE_HOST.test(parsed.hostname) &&
      parsed.pathname === '/search' &&
      parsed.searchParams.has('q')
    );
  } catch {
    return false;
  }
}

// What the note says about the overview depends on what happened to it: a
// page may have none, or one whose end the read didn't reach, which stays in.
export function searchResultsNote(overview: 'left out' | 'kept' | 'none'): string {
  const about = {
    'left out':
      " Google's AI Overview is left out of your copy: it can be wrong, and it doesn't show the user where the answer came from.",
    kept: " Its AI Overview is Google's own summary: it can be wrong, and it doesn't show the user where the answer came from, so don't answer from it.",
    none: '',
  }[overview];
  return `This is a page of search results, not an answer.${about} Unless the user only asked to search, open the result that best answers the question with webpane_open, read it, and answer from that page.`;
}

// Section headings that follow the overview on a results page, as lines of
// page text.
const SECTION_LINES = new Set([
  'Web results',
  'People also ask',
  'Top stories',
  'Things to know',
  'What people are saying',
  'Discussions and forums',
  'Recipes',
  'Places',
  'Local news',
  'Sponsored',
  'Sponsored results',
  'People also search for',
  'Related searches',
]);

export function textWithoutAiOverview(text: string): string {
  const lines = text.split('\n');
  const start = lines.findIndex((line) => line.trim() === 'AI Overview');
  if (start === -1) return text;
  const end = lines.findIndex((line, i) => i > start && SECTION_LINES.has(line.trim()));
  if (end === -1) return text;
  return [...lines.slice(0, start), OVERVIEW_LEFT_OUT, ...lines.slice(end)].join('\n');
}

const OVERVIEW_HEADING = /^(\s*)- heading "AI Overview" \[level=2\]/;
const SECTION_HEADING = /^- heading ".*" \[level=[12]\]/;

function indentOf(line: string): number {
  return line.length - line.trimStart().length;
}

export function outlineWithoutAiOverview(outline: string): string {
  const lines = outline.split('\n');
  const start = lines.findIndex((line) => OVERVIEW_HEADING.test(line));
  if (start === -1) return outline;
  const indent = indentOf(lines[start]);
  let end = start + 1;
  while (end < lines.length) {
    const line = lines[end];
    const depth = indentOf(line);
    if (depth < indent || (depth === indent && SECTION_HEADING.test(line.trimStart()))) break;
    end++;
  }
  const marker = `${' '.repeat(indent)}- text "${OVERVIEW_LEFT_OUT}"`;
  return [...lines.slice(0, start), marker, ...lines.slice(end)].join('\n');
}
