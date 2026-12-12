// A rendered-check phase (distro/rendered-check/run.mjs) that runs one eval
// task in the app as a person would: type the prompt on the new-chat screen,
// allow what the app asks to allow, and wait for the reply. It then writes
// what happened to $TASK_OUT: the model's tool calls and reply, read back from
// goose's session database, and the page left in the web pane.
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { TASKS } from './tasks.mjs';
import { callsFromMessages } from './session.mjs';

const task = TASKS.find((t) => t.id === process.env.TASK);
if (!task) throw new Error(`no task ${process.env.TASK}`);
const TIMEOUT_MS = Number(process.env.TASK_TIMEOUT ?? 300) * 1000;
// A turn has ended once the app shows no activity for this long.
const QUIET_MS = 5000;

export async function run({ win, root, startedAt, log }) {
  const input = win.locator('[data-testid="chat-input"]');
  await input.waitFor({ timeout: 120000 });
  await input.fill(task.prompt);
  await input.press('Enter');
  const sentAt = Date.now();
  log('sent', task.id, JSON.stringify(task.prompt));

  let approvals = 0;
  let lastBusy = Date.now();
  let sawBusy = false;
  let timedOut = false;
  for (;;) {
    const allow = win.getByRole('button', { name: 'Allow Once' });
    if (await allow.count()) {
      await allow.first().click();
      approvals++;
      lastBusy = Date.now();
      continue;
    }
    if (await win.locator('[data-testid="loading-indicator"]').count()) {
      sawBusy = true;
      lastBusy = Date.now();
    } else if (sawBusy && Date.now() - lastBusy > QUIET_MS) break;
    if (Date.now() - sentAt > TIMEOUT_MS) {
      timedOut = true;
      break;
    }
    await win.waitForTimeout(500);
  }
  const secs = Math.round((lastBusy - sentAt) / 1000);

  const address = win.locator('[data-testid="web-pane-address"]');
  const paneUrl = (await address.count()) ? await address.first().inputValue() : '';

  const db = join(root, 'goose/data/sessions/sessions.db');
  const rows = JSON.parse(
    execFileSync('sqlite3', ['-json', db, "select role, content_json from messages order by id"], {
      encoding: 'utf8',
    }) || '[]'
  );
  const { calls, answer } = callsFromMessages(rows);
  const config = readFileSync(join(root, 'goose/config/config.yaml'), 'utf8');
  // The run's folder is deleted after scoring. Keep goose's own logs and the
  // text the window showed, so a failure without tool calls or a reply (an
  // error from the model's engine, say) can still be read.
  const screen = await win.locator('body').innerText();
  const error = screen.match(/Ran into this error:[^\n]*/)?.[0] ?? '';
  const out = process.env.OUT;
  if (out) {
    const logs = join(root, 'goose/state/logs');
    if (existsSync(logs)) cpSync(logs, join(out, 'goose-logs'), { recursive: true });
    writeFileSync(join(out, 'screen.txt'), screen);
  }
  writeFileSync(
    process.env.TASK_OUT,
    JSON.stringify(
      { task: task.id, prompt: task.prompt, secs, timedOut, approvals, paneUrl, answer, error, calls, config, startedAt },
      null,
      2
    )
  );
  log('done', task.id, `${secs}s`, `${calls.length} calls`, timedOut ? 'TIMED OUT' : '', 'pane', paneUrl);
}
