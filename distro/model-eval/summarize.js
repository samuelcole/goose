// node summarize.js <model dir> <date> <model> <download> <goose version>:
// one Markdown table row with each task's passes across the runs.
'use strict';
const fs = require('fs');
const path = require('path');
const tasks = require('./tasks.js');

const [dir, date, model, download, version] = process.argv.slice(2);
const runs = fs
  .readdirSync(dir)
  .filter((r) => fs.existsSync(path.join(dir, r, 'score.json')))
  .map((r) => JSON.parse(fs.readFileSync(path.join(dir, r, 'score.json'), 'utf8')));
const passes = tasks.map(({ id }) => `${runs.filter((rows) => rows.find((x) => x.id === id)?.pass).length}/${runs.length}`);
const secs = runs.flat().map((x) => x.secs).sort((a, b) => a - b);
const median = secs.length ? secs[Math.floor(secs.length / 2)] : '';
console.log(`| ${date} | ${model} | ${download || '-'} | ${passes.join(' | ')} | ${median} | ${version} |`);
