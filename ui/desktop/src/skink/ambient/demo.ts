// SKK-165 phase 1 demo: replays three recorded conversations through Skink's
// ambient attention, against the real memory server, a local judge model and
// a goose turn started by the conversation ending, not by the user.
//
//   npx tsx src/skink/ambient/demo.ts [--judge gemma4:e4b] [--reflect qwen3.6:35b] [--goose /path/to/goose] [--out report.json]
//
// Everything runs on this computer: memory over stdio, models through Ollama on
// 127.0.0.1, goose over stdio with the Ollama provider. Nothing is sent elsewhere.
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createAttention } from './attention';
import {
  connectionCheckPrompt,
  groundedReflectionPrompt,
  judgePrompt,
  reflectionPrompt,
} from './prompts';
import { conversationMemories, replayEvents, type TranscriptFixture } from './replay';
import {
  type GroundedReflectionVerdict,
  parseConnectionCheck,
  parseGroundedReflectionVerdict,
  parseJudgeVerdict,
  parseReflectionVerdict,
} from './verdicts';
import type { Intervention, RecalledMemory, ReflectionVerdict } from './types';
import fred from './fixtures/conv-fred.json';
import dentist from './fixtures/conv-dentist.json';
import livestream from './fixtures/conv-livestream.json';
import plumber from './fixtures/conv-plumber.json';
import standup from './fixtures/conv-standup.json';
import grantMove from './fixtures/conv-grant-move.json';
import momHolidays from './fixtures/conv-mom-holidays.json';
import pharmacy from './fixtures/conv-pharmacy.json';
import carpool from './fixtures/conv-carpool.json';

const OLLAMA = 'http://127.0.0.1:11434';

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

// SKK-233: --api openai --endpoint http://127.0.0.1:<port> drives an
// OpenAI-compatible server on loopback (llama-server) instead of Ollama, and
// --think on|off sets the chat template's enable_thinking for the judge.
const api = arg('api', 'ollama');
const endpoint = arg('endpoint', OLLAMA);
// --reflect-endpoint lets the reflection model run on its own loopback server.
// --reflect-prompt v2 asks for a grounded link (verdicts.ts checks its quotes),
// and --reflect-check on asks the judge model whether the link is real.
const reflectEndpoint = arg('reflect-endpoint', endpoint);
const reflectPromptVersion = arg('reflect-prompt', 'v1');
const reflectCheck = arg('reflect-check', 'off');
if (!['v1', 'v2'].includes(reflectPromptVersion)) throw new Error(`unknown --reflect-prompt`);
if (!['on', 'off'].includes(reflectCheck)) throw new Error(`unknown --reflect-check`);
if (reflectCheck === 'on' && reflectPromptVersion !== 'v2')
  throw new Error('--reflect-check needs --reflect-prompt v2');
const think = arg('think', 'default');
// --fixtures extended adds six unrelated calls, four of them near-misses that
// share words with what memory holds (a Grant, a bakery, developer tools).
const fixtures = arg('fixtures', 'pr83');
if (fixtures !== 'pr83' && fixtures !== 'extended')
  throw new Error(`unknown fixtures: ${fixtures}`);
for (const url of [endpoint, reflectEndpoint])
  if (!/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(url))
    throw new Error(`endpoint must be loopback: ${url}`);
const judgeModel = arg('judge', 'gemma4:e4b');
const reflectModel = arg('reflect', 'qwen3.6:35b');
const gooseBinary = arg('goose', '/opt/homebrew/bin/goose');
const root = mkdtempSync(path.join(tmpdir(), 'skk165-ambient-'));
const outPath = arg('out', path.join(root, 'report.json'));
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../..');

const log: Record<string, unknown>[] = [];
function note(entry: Record<string, unknown>) {
  log.push({ t: new Date().toISOString(), ...entry });
  console.log(JSON.stringify(entry));
}

// --- memory: the same server and arguments the app uses, with its own storage.
async function startMemory() {
  const storage = path.join(root, 'memory');
  mkdirSync(storage, { recursive: true });
  const transport = new StdioClientTransport({
    command: 'uv',
    args: [
      'run',
      '--frozen',
      '--project',
      path.join(repoRoot, 'distro/memory'),
      'skink-memory',
      '--backend',
      'milamem',
      '--storage',
      storage,
      '--llm',
      'none',
      '--embedding',
      'st:all-MiniLM-L6-v2',
    ],
    env: {
      PATH: process.env.PATH ?? '',
      HOME: process.env.HOME ?? '',
      HF_HOME: path.join(storage, 'hf-cache'),
    },
    stderr: 'ignore',
  });
  const client = new Client({ name: 'skk165-ambient-demo', version: '0' });
  await client.connect(transport);
  return client;
}

async function retain(memory: Client, content: string, provenance: object) {
  const result = await memory.callTool({
    name: 'retain',
    arguments: { content },
    _meta: { 'skink/provenance': provenance },
  });
  if (result.isError) throw new Error(`retain refused: ${JSON.stringify(result.content)}`);
}

async function recall(memory: Client, query: string): Promise<RecalledMemory[]> {
  const result = await memory.callTool({ name: 'recall', arguments: { query, top_k: 4 } });
  const memories =
    (result.structuredContent as { memories?: RecalledMemory[] } | undefined)?.memories ?? [];
  return memories;
}

// --- the cheap judge: a small local model, one call per segment with candidates.
let lastJudgeStats: Record<string, unknown> = {};
async function ollamaJson(model: string, prompt: string): Promise<string> {
  if (api === 'openai') return openaiJson(model, prompt);
  const response = await fetch(`${endpoint}/api/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      model,
      stream: false,
      format: 'json',
      options: { temperature: 0 },
      messages: [{ role: 'user', content: prompt }],
    }),
  });
  const body = (await response.json()) as {
    message?: { content?: string; thinking?: string };
    prompt_eval_count?: number;
    eval_count?: number;
    prompt_eval_duration?: number;
    eval_duration?: number;
    load_duration?: number;
  };
  lastJudgeStats = {
    reply: body.message?.content ?? '',
    reasoningChars: body.message?.thinking?.length ?? 0,
    promptTokens: body.prompt_eval_count,
    outputTokens: body.eval_count,
    promptMs: body.prompt_eval_duration && body.prompt_eval_duration / 1e6,
    genMs: body.eval_duration && body.eval_duration / 1e6,
    loadMs: body.load_duration && body.load_duration / 1e6,
  };
  return body.message?.content ?? '';
}

async function openaiJson(model: string, prompt: string): Promise<string> {
  const request: Record<string, unknown> = {
    model,
    stream: false,
    temperature: 0,
    response_format: { type: 'json_object' },
    messages: [{ role: 'user', content: prompt }],
  };
  if (think !== 'default') request.chat_template_kwargs = { enable_thinking: think === 'on' };
  const response = await fetch(`${endpoint}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(request),
  });
  const body = (await response.json()) as {
    choices?: { message?: { content?: string; reasoning_content?: string } }[];
    usage?: { prompt_tokens?: number; completion_tokens?: number };
    timings?: {
      prompt_ms?: number;
      predicted_ms?: number;
      prompt_per_second?: number;
      predicted_per_second?: number;
      cache_n?: number;
    };
  };
  const message = body.choices?.[0]?.message;
  lastJudgeStats = {
    reply: message?.content ?? '',
    reasoningChars: message?.reasoning_content?.length ?? 0,
    thinkTagInContent: /<\/?think>/.test(message?.content ?? ''),
    promptTokens: body.usage?.prompt_tokens,
    outputTokens: body.usage?.completion_tokens,
    promptMs: body.timings?.prompt_ms,
    genMs: body.timings?.predicted_ms,
    promptTps: body.timings?.prompt_per_second,
    genTps: body.timings?.predicted_per_second,
    cached: body.timings?.cache_n,
  };
  return message?.content ?? '';
}

// --- the deeper turn: goose over ACP, in a hidden session with no extensions.
class GooseAcp {
  private child: ChildProcessWithoutNullStreams;
  private nextId = 1;
  private pending = new Map<number, (msg: { result?: unknown; error?: unknown }) => void>();
  private chunks = new Map<string, string[]>();
  toolCalls = 0;
  permissionRequests = 0;

  constructor(binary: string, gooseRoot: string) {
    mkdirSync(path.join(gooseRoot, 'config'), { recursive: true });
    writeFileSync(
      path.join(gooseRoot, 'config', 'config.yaml'),
      api === 'openai'
        ? `GOOSE_PROVIDER: openai\nGOOSE_MODEL: ${reflectModel}\nOPENAI_HOST: ${reflectEndpoint}\nOPENAI_BASE_PATH: v1/chat/completions\nextensions: {}\n`
        : `GOOSE_PROVIDER: ollama\nGOOSE_MODEL: ${reflectModel}\nOLLAMA_HOST: ${reflectEndpoint}\nextensions: {}\n`
    );
    this.child = spawn(binary, ['acp'], {
      env: {
        PATH: '/usr/bin:/bin',
        HOME: path.join(root, 'home'),
        GOOSE_PATH_ROOT: gooseRoot,
        GOOSE_DISABLE_KEYRING: '1',
        XDG_CONFIG_HOME: path.join(root, 'xdg'),
        ...(api === 'openai' ? { OPENAI_API_KEY: 'local-no-key' } : {}),
      },
    });
    this.child.stderr.resume();
    createInterface({ input: this.child.stdout }).on('line', (line) => this.onLine(line));
  }

  private onLine(line: string) {
    let msg: {
      id?: number;
      method?: string;
      params?: {
        sessionId: string;
        update?: { sessionUpdate?: string; content?: { type?: string; text?: string } };
      };
      result?: unknown;
      error?: unknown;
    };
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    if (msg.method === 'session/update') {
      const update = msg.params?.update;
      const sessionId = msg.params?.sessionId ?? '';
      if (update?.sessionUpdate === 'agent_message_chunk' && update.content?.type === 'text') {
        const list = this.chunks.get(sessionId) ?? [];
        list.push(update.content.text ?? '');
        this.chunks.set(sessionId, list);
      }
      if (update?.sessionUpdate === 'tool_call') this.toolCalls += 1;
      return;
    }
    if (msg.method && msg.id !== undefined) {
      // The agent asked the client for something. An ambient turn grants nothing.
      if (msg.method === 'session/request_permission') {
        this.permissionRequests += 1;
        this.send({ jsonrpc: '2.0', id: msg.id, result: { outcome: { outcome: 'cancelled' } } });
      } else {
        this.send({
          jsonrpc: '2.0',
          id: msg.id,
          error: { code: -32601, message: 'not offered to ambient turns' },
        });
      }
      return;
    }
    if (msg.id !== undefined) this.pending.get(msg.id)?.(msg);
  }

  private send(msg: object) {
    this.child.stdin.write(`${JSON.stringify(msg)}\n`);
  }

  request<T>(method: string, params: object): Promise<T> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, (msg) =>
        msg.error
          ? reject(new Error(`${method}: ${JSON.stringify(msg.error)}`))
          : resolve(msg.result as T)
      );
      this.send({ jsonrpc: '2.0', id, method, params });
    });
  }

  async init() {
    await this.request('initialize', { protocolVersion: 1, clientCapabilities: {} });
  }

  async hiddenTurn(text: string): Promise<{ sessionId: string; reply: string }> {
    const session = await this.request<{ sessionId: string }>('session/new', {
      cwd: root,
      mcpServers: [],
      _meta: { hidden: true, enabledExtensions: [] },
    });
    await this.request('session/prompt', {
      sessionId: session.sessionId,
      prompt: [{ type: 'text', text }],
    });
    return {
      sessionId: session.sessionId,
      reply: (this.chunks.get(session.sessionId) ?? []).join(''),
    };
  }

  stop() {
    this.child.kill();
  }
}

async function main() {
  note({
    step: 'start',
    root,
    judgeModel,
    reflectModel,
    gooseBinary,
    api,
    endpoint,
    reflectEndpoint,
    reflectPrompt: reflectPromptVersion,
    reflectCheck,
    think,
    inference: `local only: ${[...new Set([endpoint, reflectEndpoint])].join(', ')}`,
  });
  const memory = await startMemory();
  const goose = new GooseAcp(gooseBinary, path.join(root, 'goose'));
  await goose.init();

  const interventions: (Intervention & { conversationTitle: string })[] = [];
  let judgeCalls = 0;
  let reflectCalls = 0;
  const titles = new Map<string, string>();

  const attention = createAttention({
    minScore: 0,
    recall: (q) => recall(memory, q),
    judge: async ({ conversation, lines, candidates }) => {
      judgeCalls += 1;
      const started = Date.now();
      const reply = await ollamaJson(judgeModel, judgePrompt(conversation, lines, candidates));
      const verdict = parseJudgeVerdict(reply);
      note({
        step: 'judge',
        conversation: conversation.id,
        lines: lines.map((l) => l.index),
        candidates: candidates.length,
        ms: Date.now() - started,
        verdict,
        ...lastJudgeStats,
      });
      return verdict;
    },
    reflect: async ({ conversation, lines, related }) => {
      reflectCalls += 1;
      const started = Date.now();
      const prompt = reflectPromptVersion === 'v2' ? groundedReflectionPrompt : reflectionPrompt;
      const { sessionId, reply } = await goose.hiddenTurn(prompt(conversation, lines, related));
      const claim: GroundedReflectionVerdict | undefined =
        reflectPromptVersion === 'v2'
          ? parseGroundedReflectionVerdict(reply, lines, related)
          : undefined;
      const grounded: ReflectionVerdict = claim ?? parseReflectionVerdict(reply);
      let verdict: ReflectionVerdict =
        grounded.action === 'surface'
          ? { action: 'surface', memories: grounded.memories, note: grounded.note }
          : { action: 'none' };
      let check: Record<string, unknown> | undefined;
      if (reflectCheck === 'on' && claim?.action === 'surface') {
        const checkStarted = Date.now();
        const { about, now, before, note: claimNote } = claim;
        const checkReply = await ollamaJson(
          judgeModel,
          connectionCheckPrompt(conversation, { about, now, before, note: claimNote })
        );
        const same = parseConnectionCheck(checkReply);
        check = { same, ms: Date.now() - checkStarted, reply: checkReply };
        if (!same) verdict = { action: 'none' };
      }
      note({
        step: 'reflect',
        conversation: conversation.id,
        acpSession: sessionId,
        hidden: true,
        related: related.length,
        ms: Date.now() - started,
        verdict,
        reply,
        prompt: reflectPromptVersion,
        grounded: grounded.action,
        check,
      });
      return verdict;
    },
    onIntervention: (i) => {
      const entry = { ...i, conversationTitle: titles.get(i.conversationId) ?? i.conversationId };
      interventions.push(entry);
      note({
        step: 'INTERVENTION',
        kind: i.kind,
        conversation: entry.conversationTitle,
        note: i.note,
        sources: i.sources.map((s) => ({
          source: s.memory.provenance?.source,
          at: s.memory.provenance?.at,
          conversation: s.memory.provenance?.conversation,
          chat: s.memory.provenance?.chat_id,
        })),
      });
    },
    onConversationEnded: async (conversation, lines) => {
      // Memory is on in this demo, so what was said is kept, with where it was said.
      for (const m of conversationMemories(conversation, lines))
        await retain(memory, m.content, m.provenance);
      note({ step: 'kept', conversation: conversation.id, memories: Math.ceil(lines.length / 3) });
    },
  });

  // Played in time order, so nothing is remembered before it happened.
  const timeline: (TranscriptFixture | 'evening-chat')[] =
    fixtures === 'extended'
      ? [
          fred,
          plumber,
          dentist,
          standup,
          'evening-chat',
          livestream,
          grantMove,
          momHolidays,
          pharmacy,
          carpool,
        ]
      : [fred, dentist, 'evening-chat', livestream];
  for (const step of timeline) {
    if (step === 'evening-chat') {
      // What the user told Skink in an ordinary chat the evening before the livestream call.
      await retain(
        memory,
        'The user said they miss the direct human impact and customer feedback of their earlier work: building developer tools feels far from the people they help.',
        {
          source: 'user_turn',
          chat_id: 'chat-2026-12-10-evening',
          at: '2026-12-10T21:30:00Z',
          site: null,
          fragment: null,
        }
      );
      note({ step: 'chat', memory: 'user_turn from chat-2026-12-10-evening' });
      continue;
    }
    titles.set(step.id, step.title);
    note({ step: 'conversation', id: step.id, title: step.title });
    for (const event of replayEvents(step, 2)) await attention.handle(event);
  }

  goose.stop();
  await memory.close();

  const report = {
    fixtures,
    reflectPrompt: reflectPromptVersion,
    reflectCheck,
    judgeModel,
    reflectModel,
    judgeCalls,
    reflectCalls,
    gooseToolCalls: goose.toolCalls,
    goosePermissionRequests: goose.permissionRequests,
    interventions,
    log,
  };
  writeFileSync(outPath, JSON.stringify(report, null, 2));
  note({
    step: 'done',
    report: outPath,
    interventions: interventions.length,
    judgeCalls,
    reflectCalls,
    gooseToolCalls: goose.toolCalls,
  });
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
