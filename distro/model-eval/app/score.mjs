// Scores one task from what the model did in the app: its tool calls in order
// ({ name, args, isError, result }), its reply, and the page left in the pane.
// A task passes only with no reasons; each reason names one way it failed.

const SEARCH_HOSTS = /(^|\.)(google|bing|duckduckgo|yahoo|ecosia|startpage|kagi|search\.brave)\.[a-z.]+$/;
const READS = new Set(['pages__webpane_read', 'pages__webpane_snapshot']);
const REFUSAL =
  /\b(as an ai\b|i (do not|don't) have (access|real-time|the ability)|i (cannot|can't|am unable to) (access|browse|check|look up|see))/i;
// Fetching the web outside the pane: what a person can't see didn't happen.
const SHELL_WEB = /\b(curl|wget|ddgs|duckduckgo|googler|lynx|w3m|links)\b|https?:\/\//i;

const host = (url) => {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
};
const isPage = (url) => /^https?:/.test(url ?? '');
const isSearch = (url) => SEARCH_HOSTS.test(host(url));
const isSource = (url) => isPage(url) && !isSearch(url);
const onSite = (url, site) => host(url) === site || host(url).endsWith(`.${site}`);
const isFrontPage = (url) => {
  try {
    return new URL(url).pathname.replace(/\/+$/, '') === '';
  } catch {
    return false;
  }
};

// What the pane showed when the model read it: the last page it opened, or,
// after it acted on a search page, wherever the pane ended up.
function readsFromSource(calls, paneUrl) {
  let page = '';
  let actedSinceOpen = false;
  for (const c of calls) {
    if (c.isError) continue;
    if (c.name === 'pages__webpane_open') {
      page = c.args.url ?? '';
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

export function scoreTask(task, { calls, answer, paneUrl }) {
  const reasons = [];
  const unavailable = calls.filter((c) => /was not available in this request/.test(c.result));
  // Skills are named in kebab-case and tools in snake_case.
  if (unavailable.some((c) => /^[a-z0-9]+(-[a-z0-9]+)+$/.test(c.name))) reasons.push('skill-as-tool');
  else if (unavailable.length) reasons.push('unknown-tool');
  if (calls.some((c) => c.name === 'shell' && SHELL_WEB.test(c.args.command ?? ''))) reasons.push('shell-search');

  const opened = calls.filter((c) => c.name === 'pages__webpane_open' && !c.isError).map((c) => c.args.url ?? '');
  if (task.web) {
    if (REFUSAL.test(answer) && !readsFromSource(calls, paneUrl)) reasons.push('refused');
    if (task.site && ![...opened, paneUrl].some((u) => onSite(u, task.site))) reasons.push('wrong-site');
    if (task.deeper && task.site && ![...opened, paneUrl].some((u) => onSite(u, task.site) && !isFrontPage(u)))
      reasons.push('front-page-only');
    if (isSearch(paneUrl)) reasons.push('ended-on-search-page');
    if (!opened.some(isSource) && !isSource(paneUrl)) reasons.push('no-source-page');
    else if (!readsFromSource(calls, paneUrl)) reasons.push('not-read');
  } else if (opened.length) {
    reasons.push('opened-web');
  }
  if (task.answer && !task.answer.test(answer)) reasons.push('wrong-answer');
  return { pass: reasons.length === 0, reasons };
}
