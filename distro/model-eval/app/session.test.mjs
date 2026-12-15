// node --test distro/model-eval/app/session.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { callsFromMessages } from './session.mjs';

const row = (role, content) => ({ role, content_json: JSON.stringify(content) });
const request = (id, name, args) => ({ type: 'toolRequest', id, toolCall: { status: 'success', value: { name, arguments: args } } });
const response = (id, text, extra = {}) => ({
  type: 'toolResponse',
  id,
  toolResult: { status: 'success', value: { content: [{ type: 'text', text }], ...extra } },
});

test('pairs each call with its result, and reads errors goose reports as results', () => {
  // Shapes from the maintainer's diagnostics export of the Oscar chat.
  const { calls, answer } = callsFromMessages([
    row('user', [{ type: 'text', text: 'who are the oscar contenders this year' }]),
    row('assistant', [request('a', 'web-search', { command: 'Oscar contenders' })]),
    row('user', [response('a', "Tool 'web-search' was not available in this request. Available tools: [shell]")]),
    row('assistant', [{ type: 'text', text: 'Let me look.' }, request('b', 'pages__webpane_open', { url: 'https://example.com/' })]),
    row('user', [response('b', '{"url":"https://example.com/"}')]),
    row('assistant', [request('c', 'pages__webpane_read', {})]),
    row('user', [response('c', 'No page is open.', { isError: true })]),
    row('assistant', [{ type: 'text', text: 'Here they are.' }]),
  ]);
  assert.deepEqual(
    calls.map((c) => [c.name, c.isError]),
    [
      ['web-search', true],
      ['pages__webpane_open', false],
      ['pages__webpane_read', true],
    ]
  );
  assert.equal(calls[1].args.url, 'https://example.com/');
  assert.equal(answer, 'Let me look.\nHere they are.');
});

test('a call with no result yet, or one goose could not parse, is an error', () => {
  const { calls } = callsFromMessages([
    row('assistant', [request('a', 'pages__webpane_open', { url: 'https://example.com/' })]),
    row('assistant', [{ type: 'toolRequest', id: 'b', toolCall: { status: 'error', error: 'bad json' } }]),
  ]);
  assert.deepEqual(
    calls.map((c) => [c.name, c.isError]),
    [
      ['pages__webpane_open', true],
      ['(malformed)', true],
    ]
  );
});
