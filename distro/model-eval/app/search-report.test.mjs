import { test } from 'node:test';
import assert from 'node:assert/strict';
import { summarize } from './search-report.mjs';

const row = (over) => ({
  setup: 'A',
  model: 'm',
  id: 'fact',
  pass: true,
  reasons: [],
  searches: 2,
  retries: 0,
  failedActions: 0,
  opened: [],
  quotes: [],
  secs: 10,
  tokens: { total: 100 },
  requestsByPublisher: {},
  ...over,
});

test('summarize leaves robot-checked runs out of every count, and reports them as void', () => {
  const [s] = summarize([row({ searches: 2 }), row({ pass: false, reasons: ['search-blocked'], searches: 9 })]);
  assert.equal(s.runs, 2);
  assert.equal(s.void, 1);
  assert.equal(s.passed, 1);
  assert.equal(s.searches, 2);
});

test('summarize counts redirect links among opened pages as opaque', () => {
  const [s] = summarize([
    row({ opened: ['https://www.google.com/url?q=https://x.example', 'https://x.example/page'] }),
  ]);
  assert.equal(s.opaqueUrls, 1);
});

test('summarize keeps each publisher\'s highest request count in a single run', () => {
  const [s] = summarize([
    row({ requestsByPublisher: { 'a.example': 3, 'search-tool': 2 } }),
    row({ requestsByPublisher: { 'a.example': 1, 'b.example': 2 } }),
  ]);
  assert.deepEqual(s.maxRequestsPerPublisher, { 'a.example': 3, 'search-tool': 2, 'b.example': 2 });
});

test('summarize separates setups and models', () => {
  const out = summarize([row({}), row({ setup: 'B' }), row({ model: 'n' })]);
  assert.equal(out.length, 3);
});

test('summarize reports how many quoted passages were on a page read', () => {
  const [s] = summarize([row({ quotes: [{ onPage: true }, { onPage: false }] })]);
  assert.equal(s.quotesOnPage, '1/2');
});
