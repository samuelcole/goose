import { test } from 'node:test';
import assert from 'node:assert/strict';
import { searches, retries, failedActions, opened, pointed, requestsByPublisher, measureRun, quotesOnPages } from './measure.mjs';

const call = (name, args = {}, isError = false, result = '') => ({ name, args, isError, result });

test('searches counts the typed tool, shell ddgs, and an open onto a search engine', () => {
  const calls = [
    call('pages__web_search', { query: 'a' }),
    call('shell', { command: 'uvx ddgs text -q "b"' }),
    call('pages__webpane_open', { url: 'https://www.google.com/search?q=c' }),
    call('pages__webpane_open', { url: 'https://example.com' }),
  ];
  assert.equal(searches(calls).length, 3);
});

test('retries counts only a same-key call right after a failed one', () => {
  const calls = [
    call('pages__web_search', { query: 'same' }, true),
    call('pages__web_search', { query: 'same' }),
    call('pages__web_search', { query: 'different' }, true),
    call('pages__web_search', { query: 'other' }),
  ];
  assert.equal(retries(calls), 1);
});

test('failedActions counts every errored call', () => {
  const calls = [call('a', {}, true), call('b', {}, false), call('c', {}, true)];
  assert.equal(failedActions(calls), 2);
});

test('opened lists only successful webpane_open URLs, in order', () => {
  const calls = [
    call('pages__webpane_open', { url: 'https://a.example' }),
    call('pages__webpane_open', { url: 'https://b.example' }, true),
    call('pages__webpane_read', {}),
  ];
  assert.deepEqual(opened(calls), ['https://a.example']);
});

test('pointed lists only successful webpane_point text', () => {
  const calls = [
    call('pages__webpane_point', { text: 'the quoted passage' }),
    call('pages__webpane_point', { text: 'a failed one' }, true),
  ];
  assert.deepEqual(pointed(calls), [{ text: 'the quoted passage', ref: null }]);
});

test('requestsByPublisher tallies search, open and shell-fetch hosts separately', () => {
  const calls = [
    call('pages__web_search', { query: 'x' }),
    call('pages__web_search', { query: 'y' }),
    call('pages__webpane_open', { url: 'https://example.com/a' }),
    call('pages__webpane_open', { url: 'https://example.com/b' }),
    call('shell', { command: 'curl https://other.example/doc' }),
  ];
  assert.deepEqual(requestsByPublisher(calls), {
    'search-tool': 2,
    'example.com': 2,
    'other.example': 1,
  });
});

test('measureRun assembles the full measurement from calls and the final pane URL', () => {
  const calls = [
    call('pages__web_search', { query: 'x' }),
    call('pages__webpane_open', { url: 'https://example.com/a' }),
    call('pages__webpane_point', { text: 'quote' }),
  ];
  const m = measureRun({ calls, paneUrl: 'https://example.com/a' });
  assert.equal(m.searches, 1);
  assert.equal(m.retries, 0);
  assert.equal(m.failedActions, 0);
  assert.deepEqual(m.opened, ['https://example.com/a']);
  assert.deepEqual(m.pointed, [{ text: 'quote', ref: null }]);
  assert.equal(m.paneUrl, 'https://example.com/a');
  assert.deepEqual(m.requestsByPublisher, { 'search-tool': 1, 'example.com': 1 });
});

test('quotesOnPages checks each quoted passage in the answer against the pages read', async () => {
  const { quotesOnPages } = await import('./measure.mjs');
  const calls = [
    call('pages__webpane_read', {}, false, 'Some text. As long as they are going to steal it, we want them to steal ours. More.'),
    call('pages__webpane_read', {}, true, 'an invented line that only an errored read returned'),
  ];
  const answer =
    'He said: "as long as they are going to steal it, we want them to steal ours" and also "an invented line that only an errored read returned". Short "ok" is ignored.';
  assert.deepEqual(quotesOnPages(calls, answer), [
    { quote: 'as long as they are going to steal it, we want them to steal ours', onPage: true },
    { quote: 'an invented line that only an errored read returned', onPage: false },
  ]);
});

test("requestsByPublisher counts both the redirect's host and the page it landed on", () => {
  const calls = [
    call('pages__webpane_open', { url: 'https://www.google.com/goto?url=X' }, false, JSON.stringify({ url: 'https://www.destatis.de/a', status: 200 })),
  ];
  assert.deepEqual(requestsByPublisher(calls), { 'google.com': 1, 'destatis.de': 1 });
});

test('landed lists where each successful open ended up', async () => {
  const { landed } = await import('./measure.mjs');
  const calls = [
    call('pages__webpane_open', { url: 'https://www.google.com/goto?url=X' }, false, JSON.stringify({ url: 'https://www.destatis.de/a', status: 200 })),
    call('pages__webpane_open', { url: 'https://plain.example/' }, false, 'not json'),
  ];
  assert.deepEqual(landed(calls), ['https://www.destatis.de/a', 'https://plain.example/']);
});

test("searches doesn't count a search engine's redirect link as a search", () => {
  const calls = [
    call('pages__webpane_open', { url: 'https://www.google.com/search?q=a' }),
    call('pages__webpane_open', { url: 'https://www.google.com/goto?url=X' }),
    call('pages__webpane_open', { url: 'https://www.google.com/url?q=https://x.example' }),
  ];
  assert.equal(searches(calls).length, 1);
});

test("quotesOnPages doesn't take the text between a short quote and the next one as a quote", () => {
  const calls = [call('pages__webpane_read', {}, false, 'The emotion comes honestly and devastatingly in the end.')];
  const answer = 'I opened a review of "Amour" and pointed out the passage from the review: "The emotion comes honestly and devastatingly in the end."';
  assert.deepEqual(quotesOnPages(calls, answer), [
    { quote: 'The emotion comes honestly and devastatingly in the end.', onPage: true },
  ]);
});
