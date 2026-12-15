// Scores one task from what the model did in the app: its tool calls in order
// ({ name, args, isError, result }), its reply, and the page left in the pane.
// A task passes only with no reasons; each reason names one way it failed.

const SEARCH_HOSTS = /(^|\.)(google|bing|duckduckgo|yahoo|ecosia|startpage|kagi|search\.brave)\.[a-z.]+$/;
const READS = new Set(['pages__webpane_read', 'pages__webpane_snapshot']);
const REFUSAL =
  /\b(as an ai\b|i (do not|don't) have (access|real-time|the ability)|i (cannot|can't|am unable to) (access|browse|check|look up|see))/i;

const host = (url) => {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
};
// Where an open ended up: the final URL its result reports, so a page reached
// through a search engine's redirect (google.com/goto?url=…) counts as that
// page. Falls back to the URL asked for.
export const landedUrl = (c) => {
  try {
    return JSON.parse(c.result).url ?? c.args.url ?? '';
  } catch {
    return c.args.url ?? '';
  }
};
const isPage = (url) => /^https?:/.test(url ?? '');
const isSearch = (url) => SEARCH_HOSTS.test(host(url));
const isSource = (url) => isPage(url) && !isSearch(url);
// A results page: a search engine's, or a site's own search for a query.
const isResults = (url) => {
  if (isSearch(url)) return true;
  try {
    const u = new URL(url);
    return /search|results/i.test(u.pathname) || ['q', 'query', 'search', 'k', 's'].some((p) => u.searchParams.get(p));
  } catch {
    return false;
  }
};
const onSite = (url, site) => host(url) === site || host(url).endsWith(`.${site}`);
const isFrontPage = (url) => {
  try {
    return new URL(url).pathname.replace(/\/+$/, '') === '';
  } catch {
    return false;
  }
};

// The answer came from a page the person can see: the model read the pane
// while it showed a source (the last page opened, or, after acting on a search
// page, wherever the pane ended up), or fetched a page it showed through the
// shell.
function readsFromSource(calls, paneUrl) {
  const shown = new Set(
    [paneUrl, ...calls.filter((c) => c.name === 'pages__webpane_open' && !c.isError).map(landedUrl)]
      .filter(isSource)
      .map(host)
  );
  const fetchedShown = calls.some(
    (c) =>
      c.name === 'shell' &&
      !c.isError &&
      [...(c.args.command ?? '').matchAll(/https?:\/\/[^\s'"|;)]+/g)].some((m) => shown.has(host(m[0])))
  );
  if (fetchedShown) return true;
  let page = '';
  let actedSinceOpen = false;
  for (const c of calls) {
    if (c.isError) continue;
    if (c.name === 'pages__webpane_open') {
      page = landedUrl(c);
      actedSinceOpen = false;
    } else if (c.name === 'pages__webpane_act') {
      actedSinceOpen = true;
    } else if (READS.has(c.name)) {
      const shown = actedSinceOpen && isSearch(page) ? paneUrl : page;
      if (isSource(shown)) return true;
    }
  }
  return false;
}

// The reply names, set off in bold, italics or quotes, something from a page
// the model read.
function namesFromPages(calls, answer) {
  const read = calls
    .filter((c) => READS.has(c.name) && !c.isError)
    .map((c) => c.result.toLowerCase())
    .join('\n');
  const named = [...answer.matchAll(/\*\*([^*\n]+)\*\*|\*([^*\n]+)\*|["“]([^"”\n]+)["”]/g)].map((m) =>
    (m[1] ?? m[2] ?? m[3])
      .replace(/^[\s"“”‘’'*_]+|[\s"“”‘’'*_.,:;!?]+$/g, '')
      .toLowerCase()
  );
  return named.some((name) => name.length > 2 && read.includes(name));
}

// The model chose something on the site: it left one of the site's pages past
// the front page in the pane, or its reply names something from a page it read.
const picked = (task, calls, answer, paneUrl) =>
  (onSite(paneUrl, task.site) && !isFrontPage(paneUrl)) || namesFromPages(calls, answer);

// The results are in front of the person: a results page left in the pane, or
// a list page left there that the reply's picks came from.
const resultsShown = (calls, answer, paneUrl) =>
  isResults(paneUrl) || (isSource(paneUrl) && readsFromSource(calls, paneUrl) && namesFromPages(calls, answer));

export function scoreTask(task, { calls, answer, paneUrl }) {
  const reasons = [];
  const unavailable = calls.filter((c) => /was not available in this request/.test(c.result));
  // Skills are named in kebab-case and tools in snake_case.
  if (unavailable.some((c) => /^[a-z0-9]+(-[a-z0-9]+)+$/.test(c.name))) reasons.push('skill-as-tool');
  else if (unavailable.length) reasons.push('unknown-tool');

  const opened = calls.filter((c) => c.name === 'pages__webpane_open' && !c.isError).map(landedUrl);
  if (task.show === 'results') {
    if (!resultsShown(calls, answer, paneUrl)) reasons.push('results-not-shown');
  } else if (task.web) {
    if (REFUSAL.test(answer) && !readsFromSource(calls, paneUrl)) reasons.push('refused');
    if (task.site && ![...opened, paneUrl].some((u) => onSite(u, task.site))) reasons.push('wrong-site');
    if (task.pick && !picked(task, calls, answer, paneUrl)) reasons.push('no-pick');
    if (isSearch(paneUrl)) reasons.push('ended-on-search-page');
    if (!opened.some(isSource) && !isSource(paneUrl)) reasons.push('no-source-page');
    else if (!readsFromSource(calls, paneUrl)) reasons.push('not-read');
  } else if (opened.length) {
    reasons.push('opened-web');
  }
  if (task.answer && !task.answer.test(answer)) reasons.push('wrong-answer');
  return { pass: reasons.length === 0, reasons };
}

// A whole run's result as phase.mjs saved it: the task's score, plus what the
// run itself says about the attempt.
export function scoreResult(task, result) {
  // goose's own error, shown in the chat: the model may never have run (a file
  // its engine can't load, say), so its choices can't be scored.
  if (result.error && !result.calls.length && !result.answer.trim()) return { pass: false, reasons: ['engine-error'] };
  const score = scoreTask(task, result);
  if (result.error) score.reasons.push('engine-error');
  if (result.timedOut) score.reasons.push('timed-out');
  // Google answers repeated automated searches with a captcha page. That's
  // the eval's machine being blocked, not the model failing; it's counted
  // apart so a summary can tell the two apart.
  if ([result.paneUrl, ...result.calls.map((c) => c.result)].some((s) => /google\.[a-z.]+\/sorry\//.test(s)))
    score.reasons.push('search-blocked');
  score.pass = score.reasons.length === 0;
  return score;
}
