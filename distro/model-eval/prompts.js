// node prompts.js <run dir>: writes each task's prompt, and its start page if
// it has one. goose run takes only text, so the pane context Skink sends with
// each prompt (as an assistant-only resource) is put in front of the prompt.
'use strict';
const fs = require('fs');
const path = require('path');
const tasks = require('./tasks.js');
const { paneContext } = require('./skink-agent.json');

const dir = process.argv[2];
for (const { id, start, prompt } of tasks) {
  fs.writeFileSync(path.join(dir, `${id}.prompt`), start ? `${paneContext[start]}\n\n${prompt}` : prompt);
  if (start) fs.writeFileSync(path.join(dir, `${id}.start`), start);
}
