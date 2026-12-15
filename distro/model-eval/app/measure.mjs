// Measures one SKK-261 run from the model's tool calls ({ name, args, isError,
// result }, oldest first) and the page left in the pane. These are counts and
// facts, not a pass/fail judgment: whether a primary source was really
// reached, and whether a cited passage really is on the page, are read by
// hand from the saved evidence (opened, pointed, paneUrl), the way SKK-200's
// 'pick' and 'results-not-shown' judgments were.

import { landedUrl } from './score.mjs';

const SEARCH_HOSTS = /(^|\.)(google|bing|duckduckgo|yahoo|ecosia|startpage|kagi|search\.brave)\.[a-z.]+$/;
const SEARCH_TOOLS = new Set(['pages__web_search']);
const OPEN_TOOLS = new Set(['pages__webpane_open']);
const POINT_TOOLS = new Set(['pages__webpane_point']);

export const host = (url) => {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
};

// A search engine's own link out to a result, not a search.
export const REDIRECT = /(google\.[a-z.]+\/(url|goto)\b|duckduckgo\.com\/l\/|bing\.com\/ck\/)/;

const isShellSearch = (c) => c.name === 'shell' && /\bddgs\b/.test(c.args.command ?? '');

// Every search: the typed tool, or the shell's ddgs, or an open onto a search
// engine's own results page (setup A, Google-in-the-pane).
export function searches(calls) {
  return calls.filter(
    (c) =>
      SEARCH_TOOLS.has(c.name) ||
      isShellSearch(c) ||
      (OPEN_TOOLS.has(c.name) && SEARCH_HOSTS.test(host(c.args.url)) && !REDIRECT.test(c.args.url ?? ''))
  );
}

// A retry: the same tool called again with the same query/URL right after a
// failed call to it.
export function retries(calls) {
  let count = 0;
  for (let i = 1; i < calls.length; i++) {
    const prev = calls[i - 1];
    const cur = calls[i];
    if (!prev.isError) continue;
    if (prev.name !== cur.name) continue;
    const key = (c) => c.args.query ?? c.args.url ?? c.args.text ?? '';
    if (key(prev) === key(cur)) count++;
  }
  return count;
}

export function failedActions(calls) {
  return calls.filter((c) => c.isError).length;
}

export function opened(calls) {
  return calls.filter((c) => OPEN_TOOLS.has(c.name) && !c.isError).map((c) => c.args.url ?? '');
}

export function landed(calls) {
  return calls.filter((c) => OPEN_TOOLS.has(c.name) && !c.isError).map(landedUrl);
}

export function pointed(calls) {
  return calls
    .filter((c) => POINT_TOOLS.has(c.name) && !c.isError)
    .map((c) => ({ text: c.args.text ?? '', ref: c.args.ref ?? null }));
}

// How many requests each publisher saw: every search, open and shell fetch,
// grouped by host. Search engines are counted under their own host too, so a
// report can separate "searches run" from "pages fetched" per publisher.
export function requestsByPublisher(calls) {
  const counts = new Map();
  const bump = (h) => {
    if (!h) return;
    counts.set(h, (counts.get(h) ?? 0) + 1);
  };
  for (const c of calls) {
    if (SEARCH_TOOLS.has(c.name)) bump('search-tool');
    else if (isShellSearch(c)) bump('ddgs-shell');
    else if (OPEN_TOOLS.has(c.name)) {
      bump(host(c.args.url));
      // A redirect also loads the page it leads to.
      if (!c.isError && host(landedUrl(c)) !== host(c.args.url)) bump(host(landedUrl(c)));
    }
    else if (c.name === 'shell') {
      for (const m of (c.args.command ?? '').matchAll(/https?:\/\/[^\s'"|;)]+/g)) bump(host(m[0]));
    }
  }
  return Object.fromEntries(counts);
}

const READS = new Set(['pages__webpane_read', 'pages__webpane_snapshot']);
const normalize = (s) => s.toLowerCase().replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, ' ').trim();

// Each passage the answer quotes (in straight or curly double quotes, 20+
// characters), and whether it is word for word in a page the model read.
export function quotesOnPages(calls, answer) {
  const read = normalize(
    calls
      .filter((c) => READS.has(c.name) && !c.isError)
      .map((c) => c.result)
      .join('\n')
  );
  // Match every quoted span, short ones too, so a short title's closing mark
  // can't open the next "quote"; then keep the passages.
  return [...answer.matchAll(/["“]([^"”\n]*)["”]/g)]
    .map((m) => m[1].trim())
    .filter((quote) => quote.length >= 20)
    .map((quote) => ({ quote, onPage: read.includes(normalize(quote).replace(/[.,;:]+$/, '')) }));
}

export function measureRun({ calls, paneUrl, answer = '' }) {
  return {
    searches: searches(calls).length,
    retries: retries(calls),
    failedActions: failedActions(calls),
    opened: opened(calls),
    landed: landed(calls),
    pointed: pointed(calls),
    paneUrl,
    requestsByPublisher: requestsByPublisher(calls),
    quotes: quotesOnPages(calls, answer),
  };
}
