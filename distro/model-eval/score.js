// node score.js <run dir>: scores each task's goose output and pages call log.
'use strict';
const fs = require('fs');
const path = require('path');
const tasks = require('./tasks.js');

const dir = process.argv[2];
const file = (id, ext) => path.join(dir, `${id}.${ext}`);
const readIf = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '');

function gooseMessages(id) {
  try {
    // goose may print a line before its JSON.
    return JSON.parse(readIf(file(id, 'out.json')).replace(/^[^{]*/s, '')).messages;
  } catch {
    return [];
  }
}

const rows = tasks.map(({ id, pass }) => {
  const calls = readIf(file(id, 'calls.jsonl')).split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const messages = gooseMessages(id);
  const answer = messages
    .filter((m) => m.role === 'assistant')
    .flatMap((m) => m.content.filter((c) => c.type === 'text').map((c) => c.text))
    .join('\n');
  const requests = messages.flatMap((m) => m.content.filter((c) => c.type === 'toolRequest' && c.toolCall));
  const malformed = requests.filter(
    (r) => r.toolCall.status !== 'success' || !/^pages__/.test(r.toolCall.value?.name ?? '')
  ).length;
  const [, exit = '', secs = ''] = readIf(file(id, 'meta')).match(/exit=(\d+) secs=(\d+)/) || [];
  return {
    id,
    pass: Boolean(pass(calls, answer)),
    calls: calls.length,
    callErrors: calls.filter((c) => c.isError).length,
    malformed,
    exit: Number(exit),
    secs: Number(secs),
    answer: answer.slice(0, 160).replace(/\s+/g, ' '),
  };
});
console.log(JSON.stringify(rows));
