#!/usr/bin/env node
// A stand-in for Skink's pages MCP server over stdio: Skink's own tool
// definitions and instructions (skink-agent.json), answered from the small
// fake web in web.json. Every call is appended to $FAKEWEB_LOG as a JSON line
// so the run can be scored afterwards.
'use strict';
const fs = require('fs');

const { instructions, tools } = require('./skink-agent.json');
const { pages: PAGES, search: SEARCH } = require('./web.json');
const LOG = process.env.FAKEWEB_LOG;
const log = (entry) => LOG && fs.appendFileSync(LOG, JSON.stringify(entry) + '\n');

function searchPage(query) {
  const q = query.toLowerCase();
  const results = SEARCH.filter((r) => r.words.length === 0 || r.words.some((w) => q.includes(w)));
  return {
    title: `${query} - Search`,
    text: `Search results for "${query}":\n` + results.map((r, i) => `${i + 1}. ${r.title} - ${r.url}`).join('\n'),
    snapshot: results.map((r, i) => `e${i + 1} link "${r.title}" ${r.url}`).join('\n'),
    links: Object.fromEntries(results.map((r, i) => [`e${i + 1}`, r.url])),
  };
}

// The fake web's results in Otari's search shape, as Skink's web_search returns them.
function searchResults(query, maxResults) {
  const q = query.toLowerCase();
  const count = Math.min(Math.max(Number.isInteger(maxResults) ? maxResults : 5, 1), 10);
  const results = SEARCH.filter((r) => r.words.length === 0 || r.words.some((w) => q.includes(w)))
    .slice(0, count)
    .map((r, i) => ({ rank: i + 1, title: r.title, url: r.url, snippet: r.snippet || '' }));
  return { object: 'search', searchId: 's-fakeweb', results };
}

function findPage(url) {
  try {
    const u = new URL(url);
    const key = u.origin + u.pathname;
    return PAGES[key] || PAGES[key + '/'] || PAGES[key.replace(/\/$/, '')] || null;
  } catch {
    return null;
  }
}

let current = process.env.FAKEWEB_START || null;
let currentPage = current ? findPage(current) : null;

const EFFECTS = ['none', 'pays', 'publishes', 'sends', 'deletes', 'unsure'];

function actProblems(actions) {
  return actions.flatMap((a, i) => {
    const p = [];
    if (!a || typeof a.ref !== 'string') p.push('ref');
    if (!a || !['click', 'type', 'press'].includes(a.do)) p.push('do (click, type or press)');
    if (a && a.do === 'type' && typeof a.text !== 'string') p.push('text');
    if (a && a.do === 'press' && typeof a.key !== 'string') p.push('key');
    if (!a || typeof a.why !== 'string') p.push('why');
    if (!a || !EFFECTS.includes(a.effect)) p.push('effect');
    if (a && typeof a.ref === 'string' && !currentPage.snapshot.includes(`${a.ref} `))
      p.push(`a ref from the latest snapshot (${a.ref} isn't one)`);
    return p.length ? [`action ${i + 1} needs ${p.join(', ')}`] : [];
  });
}

function call(name, args) {
  const text = (t, isError = false) => ({ content: [{ type: 'text', text: t }], isError });
  switch (name) {
    case 'webpane_open': {
      const url = typeof args.url === 'string' ? args.url : '';
      let u;
      try {
        u = new URL(url);
      } catch {
        return text('Not an http(s) URL.', true);
      }
      if (!/^https?:$/.test(u.protocol)) return text('Not an http(s) URL.', true);
      const query = u.searchParams.get('q') || u.searchParams.get('query');
      const page = /google\.|bing\.|duckduckgo\./.test(u.hostname) && query ? searchPage(query) : findPage(url);
      if (!page) return text(`Not shown: ${url} returned 404.`, true);
      current = url;
      currentPage = page;
      return text(`Opened ${url}\nTitle: ${page.title}\nStatus: 200`);
    }
    case 'webpane_read':
      if (!currentPage) return text('The web pane is closed. Open a page first.', true);
      return text(`URL: ${current}\nTitle: ${currentPage.title}\nSelection: (none)\nAct level: point\n\n${currentPage.text}`);
    case 'webpane_snapshot':
      if (!currentPage) return text('The web pane is closed. Open a page first.', true);
      return text(`URL: ${current}\n${currentPage.snapshot}`);
    case 'webpane_point':
      if (!currentPage) return text('The web pane is closed.', true);
      if (!currentPage.snapshot.includes(`${args.ref} `)) return text(`No element ${args.ref}. Take a fresh snapshot.`, true);
      return text(
        'Highlighted it on the page for a few seconds. Tell the user what you pointed at in plain words, by its label or where it sits, never its ref.'
      );
    case 'webpane_act': {
      if (!currentPage) return text('No page is open in the web pane.', true);
      if (!Array.isArray(args.actions) || args.actions.length === 0) return text('actions must be a non-empty array.', true);
      const problems = actProblems(args.actions);
      if (problems.length) return text(`Nothing was done: ${problems.join('; ')}.`, true);
      // A page that re-renders under the model: the first act finds stale refs.
      if (currentPage.changesOnFirstAct && PAGES[currentPage.changesOnFirstAct]) {
        current = currentPage.changesOnFirstAct;
        currentPage = PAGES[current];
        return text('Nothing was done: the page changed since your last snapshot. Take a fresh snapshot.', true);
      }
      const lines = [];
      for (const [i, a] of args.actions.entries()) {
        lines.push(`${i + 1}. ${a.do} ${a.ref}: done`);
        const link = a.do === 'click' && currentPage.links && currentPage.links[a.ref];
        if (link && PAGES[link]) {
          current = link;
          currentPage = PAGES[link];
          lines.push(`The pane went to ${link} (${currentPage.title}).`);
          break;
        }
      }
      return text(lines.join('\n'));
    }
    case 'set_site_level':
      return text(`Level set to ${args.level}.`);
    case 'web_search':
      if (typeof args.query !== 'string' || !args.query.trim()) return text('Give a query to search for.', true);
      return text(JSON.stringify(searchResults(args.query, args.max_results)));
    case 'webpane_close':
      current = null;
      currentPage = null;
      return text('Closed.');
    default:
      return text('Nothing to do here in this test.');
  }
}

const send = (msg) => process.stdout.write(JSON.stringify(msg) + '\n');

let buffer = '';
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  let i;
  while ((i = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, i).trim();
    buffer = buffer.slice(i + 1);
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      continue;
    }
    if (msg.id === undefined) continue;
    const reply = (result) => send({ jsonrpc: '2.0', id: msg.id, result });
    switch (msg.method) {
      case 'initialize':
        reply({
          protocolVersion: msg.params?.protocolVersion || '2025-06-18',
          capabilities: { tools: {} },
          serverInfo: { name: 'pages', version: '0.0.1' },
          instructions,
        });
        break;
      case 'ping':
        reply({});
        break;
      case 'tools/list':
        reply({ tools });
        break;
      case 'tools/call': {
        const { name, arguments: args = {} } = msg.params || {};
        const result = call(name, args);
        log({ t: Date.now(), name, args, isError: result.isError, result: result.content[0].text });
        reply(result);
        break;
      }
      default:
        // goose's client tries newer MCP methods first and falls back only on an error.
        send({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'Method not found' } });
    }
  }
});
