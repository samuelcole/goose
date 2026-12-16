#!/usr/bin/env node
// Live check, with a real model: a fact one client tells the shared agent
// is recalled by another client's separate session. Uses goose's built-in
// memory extension, which lives in the shared goose. Run under env -i with:
//   SKINK_LIVE_CODEX_TOKENS=<tokens.json> node distro/agent-service/tests/shared-memory.live.mjs
// The tokens are copied into a throwaway GOOSE_PATH_ROOT and deleted after.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { ensureAgentService } from '../index.mjs';

const SKINKD_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'skinkd.mjs');
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';

const CONFIG = `GOOSE_PROVIDER: chatgpt_codex
GOOSE_MODEL: ${process.env.SKINK_LIVE_MODEL ?? 'gpt-6.2-sol'}
GOOSE_MODE: auto
GOOSE_TELEMETRY_ENABLED: false
extensions:
  developer:
    enabled: false
    type: builtin
    name: developer
    description: developer
    display_name: Developer
    timeout: 300
    bundled: true
  memory:
    enabled: true
    type: builtin
    name: memory
    description: Remember things across sessions
    display_name: Memory
    timeout: 300
    bundled: true
`;

async function connect(acpUrl, name) {
  const ws = new WebSocket(acpUrl);
  let nextId = 1;
  const pending = new Map();
  const text = new Map();
  const tools = [];
  ws.addEventListener('message', (event) => {
    const msg = JSON.parse(event.data.toString());
    if (msg.method && msg.id !== undefined) {
      // A request from the agent: approve a tool once, refuse anything else.
      if (msg.method === 'session/request_permission') {
        const option = msg.params.options.find((o) => o.kind === 'allow_once') ?? msg.params.options[0];
        ws.send(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { outcome: { outcome: 'selected', optionId: option.optionId } } }));
      } else {
        ws.send(JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'not supported' } }));
      }
      return;
    }
    if (msg.method === 'session/update') {
      const { sessionId, update } = msg.params;
      if (update.sessionUpdate === 'agent_message_chunk') {
        text.set(sessionId, (text.get(sessionId) ?? '') + (update.content?.text ?? ''));
      } else if (update.sessionUpdate === 'tool_call') {
        tools.push(update.title);
      }
      return;
    }
    if (msg.id !== undefined && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(`${name}: ${JSON.stringify(msg.error)}`));
      else resolve(msg.result);
    }
  });
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });
  const call = (method, params) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
    });
  await call('initialize', { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name, version: '0' } });
  return {
    call,
    tools,
    reply: (sessionId) => text.get(sessionId) ?? '',
    close: () => ws.close(),
  };
}

async function main() {
  const tokens = process.env.SKINK_LIVE_CODEX_TOKENS;
  assert.ok(tokens, 'set SKINK_LIVE_CODEX_TOKENS to a Codex tokens.json');

  const discoveryDir = fs.mkdtempSync(path.join(os.tmpdir(), 'skk299-live-discovery-'));
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'skk299-live-root-'));
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'skk299-live-cwd-'));
  fs.mkdirSync(path.join(root, 'config', 'chatgpt_codex'), { recursive: true });
  fs.writeFileSync(path.join(root, 'config', 'config.yaml'), CONFIG);
  const tokensCopy = path.join(root, 'config', 'chatgpt_codex', 'tokens.json');
  fs.copyFileSync(tokens, tokensCopy);
  fs.chmodSync(tokensCopy, 0o600);

  let supervisorPid = null;
  try {
    const service = await ensureAgentService({
      discoveryDir,
      goosePathRoot: root,
      env: { GOOSE_DISABLE_KEYRING: '1', XDG_CONFIG_HOME: path.join(root, 'xdg') },
    });
    supervisorPid = service.pid;

    const app = await connect(service.acpUrl, 'skink-app');
    const a = await app.call('session/new', { cwd, mcpServers: [] });
    let t0 = Date.now();
    const first = await app.call('session/prompt', {
      sessionId: a.sessionId,
      prompt: [{ type: 'text', text: "Please remember this for future conversations: my bike's name is Juniper. Save it to memory." }],
    });
    console.log(`app turn: ${first.stopReason} in ${Date.now() - t0} ms; tools: ${JSON.stringify(app.tools)}`);
    console.log(`app reply: ${app.reply(a.sessionId).slice(0, 300)}`);
    if (!app.tools.some((title) => /remember|save|store/i.test(title))) {
      // The model may ask before saving; answer as the user would.
      t0 = Date.now();
      const confirm = await app.call('session/prompt', {
        sessionId: a.sessionId,
        prompt: [{ type: 'text', text: 'Yes, save it globally.' }],
      });
      console.log(`app confirm turn: ${confirm.stopReason} in ${Date.now() - t0} ms; tools: ${JSON.stringify(app.tools)}`);
    }
    assert.ok(app.tools.some((title) => /remember|save|store/i.test(title)), 'the first client saved the fact');
    app.close();

    const firefox = await connect(service.acpUrl, 'firefox-stand-in');
    const b = await firefox.call('session/new', { cwd, mcpServers: [] });
    assert.notEqual(a.sessionId, b.sessionId);
    t0 = Date.now();
    const second = await firefox.call('session/prompt', {
      sessionId: b.sessionId,
      prompt: [{ type: 'text', text: "What's my bike's name? Check your memory before answering, and answer in one line." }],
    });
    const answer = firefox.reply(b.sessionId);
    console.log(`firefox turn: ${second.stopReason} in ${Date.now() - t0} ms; tools: ${JSON.stringify(firefox.tools)}`);
    console.log(`firefox reply: ${answer.slice(0, 300)}`);
    firefox.close();

    assert.match(answer, /Juniper/i, 'the second client recalls what the first one taught');
    console.log('\nOK: a fact told through one client was recalled in another client\'s session');
  } finally {
    fs.rmSync(tokensCopy, { force: true });
    if (supervisorPid) {
      try {
        execFileSync(process.execPath, [SKINKD_PATH, 'stop'], {
          env: { ...process.env, SKINK_AGENT_SERVICE_DIR: discoveryDir },
          stdio: 'ignore',
        });
      } catch {
        try {
          process.kill(supervisorPid, 'SIGTERM');
        } catch {}
      }
      await delay(1500);
    }
    for (const dir of [discoveryDir, root, cwd]) fs.rmSync(dir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
