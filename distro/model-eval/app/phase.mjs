// A rendered-check phase (distro/rendered-check/run.mjs) that runs one eval
// task in the app as a person would: type the prompt on the new-chat screen,
// allow what the app asks to allow, and wait for the reply. It then writes
// what happened to $TASK_OUT: the model's tool calls and reply, read back from
// goose's session database, the session's token counts, and the page left in
// the web pane.
//
// A task with repeatOf first runs that task's prompt in its own chat, waits for
// memory to keep it, then asks its own prompt in a new chat. Only the new chat
// is measured.
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { TASKS } from './task-set.mjs';
import { callsFromMessages } from './session.mjs';

const task = TASKS.find((t) => t.id === process.env.TASK);
if (!task) throw new Error(`no task ${process.env.TASK}`);
const TIMEOUT_MS = Number(process.env.TASK_TIMEOUT ?? 300) * 1000;
// A turn has ended once the app shows no activity for this long.
const QUIET_MS = 5000;
// Skink's memory server loads a model when it starts and refuses saves until
// it has (see the workflow's pitfalls).
const MEMORY_WARMUP_MS = 90000;

const sql = (db, query) =>
  JSON.parse(execFileSync('sqlite3', ['-json', db, query], { encoding: 'utf8' }) || '[]');

async function ask(win, prompt, log) {
  const input = win.locator('[data-testid="chat-input"]').filter({ visible: true });
  await input.first().waitFor({ timeout: 120000 });
  await input.first().fill(prompt);
  await input.first().press('Enter');
  const sentAt = Date.now();
  log('sent', JSON.stringify(prompt));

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
    if (await win.locator('[data-testid="loading-indicator"]').filter({ visible: true }).count()) {
      sawBusy = true;
      lastBusy = Date.now();
    } else if (sawBusy && Date.now() - lastBusy > QUIET_MS) break;
    if (Date.now() - sentAt > TIMEOUT_MS) {
      timedOut = true;
      break;
    }
    await win.waitForTimeout(500);
  }
  return { secs: Math.round((lastBusy - sentAt) / 1000), approvals, timedOut };
}

export async function run({ win, root, startedAt, log }) {
  const db = join(root, 'goose/data/sessions/sessions.db');
  let warmup = null;
  if (task.repeatOf) {
    const prior = TASKS.find((t) => t.id === task.repeatOf);
    await win.locator('[data-testid="chat-input"]').first().waitFor({ timeout: 120000 });
    log('waiting for memory to load');
    await win.waitForTimeout(MEMORY_WARMUP_MS);
    warmup = await ask(win, prior.prompt, log);
    // Give memory's save at the turn's end time to finish before leaving.
    await win.waitForTimeout(15000);
    await win.evaluate(() => (window.location.hash = '#/'));
    await win.waitForTimeout(2000);
  }
  const before = existsSync(db) ? sql(db, 'select coalesce(max(id), 0) as id from messages')[0].id : 0;
  const { secs, approvals, timedOut } = await ask(win, task.prompt, log);

  const address = win.locator('[data-testid="web-pane-address"]').filter({ visible: true });
  const paneUrl = (await address.count()) ? await address.first().inputValue() : '';

  // The measured chat is the session that got the newest user message.
  const [{ session_id: sessionId } = {}] = sql(
    db,
    `select session_id from messages where id > ${before} and role = 'user' order by id desc limit 1`
  );
  const rows = sessionId
    ? sql(db, `select role, content_json from messages where session_id = '${sessionId}' and id > ${before} order by id`)
    : [];
  const { calls, answer } = callsFromMessages(rows);
  const [tokens = {}] = sessionId
    ? sql(
        db,
        `select accumulated_input_tokens as input, accumulated_output_tokens as output, accumulated_total_tokens as total from sessions where id = '${sessionId}'`
      )
    : [];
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
      {
        task: task.id,
        prompt: task.prompt,
        secs,
        timedOut,
        approvals,
        paneUrl,
        answer,
        error,
        calls,
        tokens,
        warmup,
        config,
        startedAt,
      },
      null,
      2
    )
  );
  log('done', task.id, `${secs}s`, `${calls.length} calls`, timedOut ? 'TIMED OUT' : '', 'pane', paneUrl);
}
