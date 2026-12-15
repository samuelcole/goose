// Exercises memoryHost.ts against a real stdio MCP server (the fake fixture
// in __fixtures__), the way the desktop app's main process will reach the
// real milamem server. See distro/memory/CONTRACT.md.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { recalledTexts, resetRecalledLedgerForTests } from './recalledLedger';
import {
  buildMemoryCommand,
  createMemoryHost,
  DEFAULT_CONNECT_TIMEOUT_MS,
  registerMemoryIpc,
  withPackagedDefault,
  type MemoryHost,
  type MemoryHostOptions,
} from './memoryHost';
import type { MemoryRuntime, MemoryRuntimeStatus } from './memoryRuntime';
import {
  AGENT_RECALL_LIMITS,
  DEFAULT_MEMORY_BACKEND,
  TURN_RECALL_LIMITS,
  DEFAULT_MEMORY_MODE,
  type MemoryBackend,
  type MemorySettings,
} from './types';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE_PATH = path.join(__dirname, '__fixtures__', 'fakeMemoryServer.mjs');

const hosts: MemoryHost[] = [];
const tmpDirs: string[] = [];

afterEach(async () => {
  for (const host of hosts.splice(0)) {
    await host.stop();
  }
  for (const dir of tmpDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  resetRecalledLedgerForTests();
});

function makeTmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skink-memory-test-'));
  tmpDirs.push(dir);
  return dir;
}

function fakeServerCommand(args: string[]): string {
  return JSON.stringify([process.execPath, FIXTURE_PATH, ...args]);
}

interface HostTestOptions extends Partial<MemoryHostOptions> {
  settings?: Partial<MemorySettings>;
}

function makeHost(opts: HostTestOptions = {}): { host: MemoryHost; storageDir: string } {
  const storageDir = opts.storageDir ?? makeTmpDir();
  const settings: MemorySettings = {
    backend: opts.settings?.backend ?? DEFAULT_MEMORY_BACKEND,
    mode: opts.settings?.mode ?? DEFAULT_MEMORY_MODE,
  };
  const host = createMemoryHost({
    readMemorySettings: opts.readMemorySettings ?? (() => settings),
    storageDir,
    isPackaged: opts.isPackaged ?? false,
    env: opts.env ?? process.env,
    logger: opts.logger ?? { info: () => {}, error: () => {} },
    connectTimeoutMs: opts.connectTimeoutMs,
    runtime: opts.runtime,
    restartBackoff: opts.restartBackoff,
    complete: opts.complete,
  });
  hosts.push(host);
  return { host, storageDir };
}

// These tests start a real memory server process and talk MCP to it. On a busy
// machine, starting node alone can take several seconds, so they get more than
// vitest's 5-second default.
const realServer = { timeout: 20_000 };

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function readLogLines(logPath: string): Array<Record<string, unknown>> {
  if (!fs.existsSync(logPath)) return [];
  return fs
    .readFileSync(logPath, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

describe('memoryHost', realServer, () => {
  it('sends main-built provenance with retainUserTurn, and the server records it', async () => {
    const storageDir = makeTmpDir();
    const logPath = path.join(storageDir, 'retain.log');
    const { host } = makeHost({
      storageDir,
      env: { ...process.env, SKINK_MEMORY_COMMAND: fakeServerCommand(['--log', logPath]) },
    });

    await host.start();
    const before = Date.now();
    await host.retainUserTurn('session-123', 'remember this fact');
    const after = Date.now();

    const entries = readLogLines(logPath);
    expect(entries).toHaveLength(1);
    expect(entries[0].arguments).toEqual({ content: 'remember this fact' });
    const provenance = entries[0].provenance as {
      source: string;
      chat_id: string;
      at: string;
      site: null;
      fragment: null;
    };
    expect(provenance.source).toBe('user_turn');
    expect(provenance.chat_id).toBe('session-123');
    expect(provenance.site).toBeNull();
    expect(provenance.fragment).toBeNull();
    const atMs = Date.parse(provenance.at);
    expect(atMs).toBeGreaterThanOrEqual(before - 1000);
    expect(atMs).toBeLessThanOrEqual(after + 1000);
  });

  it('exposes retainUserTurn with only (sessionId, text): there is no channel for the renderer to supply provenance', () => {
    const { host } = makeHost();
    expect(host.retainUserTurn.length).toBe(2);
  });

  it('sends main-built provenance with retainObserved, source "observed" and the given site', async () => {
    const storageDir = makeTmpDir();
    const logPath = path.join(storageDir, 'retain.log');
    const { host } = makeHost({
      storageDir,
      env: { ...process.env, SKINK_MEMORY_COMMAND: fakeServerCommand(['--log', logPath]) },
    });

    await host.start();
    await host.retainObserved('session-123', 'https://example.com', 'you looked at boots');

    const entries = readLogLines(logPath);
    expect(entries).toHaveLength(1);
    expect(entries[0].arguments).toEqual({ content: 'you looked at boots' });
    const provenance = entries[0].provenance as {
      source: string;
      chat_id: string;
      site: string | null;
      fragment: null;
    };
    expect(provenance.source).toBe('observed');
    expect(provenance.chat_id).toBe('session-123');
    expect(provenance.site).toBe('https://example.com');
    expect(provenance.fragment).toBeNull();
  });

  it('keeps a conversation Skink heard, naming where it was said', async () => {
    const storageDir = makeTmpDir();
    const logPath = path.join(storageDir, 'retain.log');
    const handlers = new Map<string, (...args: unknown[]) => unknown>();
    const { host } = makeHost({
      storageDir,
      env: { ...process.env, SKINK_MEMORY_COMMAND: fakeServerCommand(['--log', logPath]) },
    });
    registerMemoryIpc({ handle: (channel, handler) => handlers.set(channel, handler) }, host);
    await host.start();

    const conversation = { id: 'meeting-1', title: 'Call with Dana', lines: [3, 5] };
    await handlers.get('skink-memory:retain-conversation')?.(
      {},
      '2026-12-11T14:00:03.000Z',
      conversation,
      'In "Call with Dana": Dana: the grant reopens in January.'
    );
    // Malformed references are refused before reaching the server.
    for (const bad of [
      { ...conversation, id: '' },
      { ...conversation, lines: [5, 3] },
      { ...conversation, lines: [1.5, 2] },
      { id: 'x', title: 't' },
      null,
    ]) {
      await handlers.get('skink-memory:retain-conversation')?.(
        {},
        '2026-12-11T14:00:03.000Z',
        bad,
        'no'
      );
    }
    await handlers.get('skink-memory:retain-conversation')?.({}, 'not a date', conversation, 'no');

    const entries = readLogLines(logPath);
    expect(entries).toHaveLength(1);
    expect(entries[0].provenance).toEqual({
      source: 'conversation',
      chat_id: 'meeting-1',
      at: '2026-12-11T14:00:03.000Z',
      site: null,
      fragment: null,
      conversation,
    });
  });

  it('sends main-built provenance with retainInferred, source "inferred" and the given site', async () => {
    const storageDir = makeTmpDir();
    const logPath = path.join(storageDir, 'retain.log');
    const { host } = makeHost({
      storageDir,
      env: { ...process.env, SKINK_MEMORY_COMMAND: fakeServerCommand(['--log', logPath]) },
    });

    await host.start();
    await host.retainInferred('session-123', 'https://example.com', "Skink's guess: hiking trip");

    const entries = readLogLines(logPath);
    expect(entries).toHaveLength(1);
    const provenance = entries[0].provenance as { source: string; site: string | null };
    expect(provenance.source).toBe('inferred');
    expect(provenance.site).toBe('https://example.com');
  });

  it('retainObserved and retainInferred are no-ops (never throw) unless the backend is milamem', async () => {
    const { host } = makeHost({ settings: { backend: 'off' } });
    await expect(host.retainObserved('s', 'https://example.com', 'text')).resolves.toBeUndefined();
    await expect(host.retainInferred('s', 'https://example.com', 'text')).resolves.toBeUndefined();
  });

  it('returns [] when recall times out', async () => {
    const { host } = makeHost({
      env: {
        ...process.env,
        SKINK_MEMORY_COMMAND: fakeServerCommand(['--recall-delay-ms', '10000']),
      },
    });
    await host.start();

    const memories = await host.recallForTurn('session-1', 'what do we know?');
    expect(memories).toEqual([]);
  });

  it('drops malformed and oversize recall entries, and applies the caps', async () => {
    const storageDir = makeTmpDir();
    const resultPath = path.join(storageDir, 'recall-result.json');
    const goodProvenance = {
      source: 'user_turn',
      chat_id: 'earlier-chat',
      at: new Date().toISOString(),
      site: null,
      fragment: null,
    };
    const oversizeContent = 'x'.repeat(1001); // over maxCharsPerMemory (1000)
    fs.writeFileSync(
      resultPath,
      JSON.stringify({
        memories: [
          { content: 'first memory', provenance: goodProvenance },
          { content: oversizeContent, provenance: goodProvenance },
          { content: 'missing provenance' },
          { content: 42, provenance: goodProvenance },
          { content: 'bad site', provenance: { ...goodProvenance, site: 'evil.example' } },
          { content: 'second memory', provenance: goodProvenance },
        ],
      })
    );
    const { host } = makeHost({
      storageDir,
      env: {
        ...process.env,
        SKINK_MEMORY_COMMAND: fakeServerCommand(['--recall-result-file', resultPath]),
      },
    });
    await host.start();

    const memories = await host.recallForTurn('session-1', 'query text');
    expect(memories).toEqual([
      { content: 'first memory', provenance: goodProvenance },
      { content: 'second memory', provenance: goodProvenance },
    ]);
  });

  it('recalls observed/inferred memories, requiring a string site rather than null', async () => {
    const storageDir = makeTmpDir();
    const resultPath = path.join(storageDir, 'recall-result.json');
    const observedProvenance = {
      source: 'observed',
      chat_id: 'earlier-chat',
      at: new Date().toISOString(),
      site: 'https://example.com',
      fragment: null,
    };
    fs.writeFileSync(
      resultPath,
      JSON.stringify({
        memories: [
          { content: 'you looked at boots', provenance: observedProvenance },
          // observed/inferred with a null site is malformed and dropped.
          { content: 'bad', provenance: { ...observedProvenance, site: null } },
        ],
      })
    );
    const { host } = makeHost({
      storageDir,
      env: {
        ...process.env,
        SKINK_MEMORY_COMMAND: fakeServerCommand(['--recall-result-file', resultPath]),
      },
    });
    await host.start();

    const memories = await host.recallForTurn('session-1', 'query text');
    expect(memories).toEqual([{ content: 'you looked at boots', provenance: observedProvenance }]);
  });

  it('recalls conversation memories with where they were said, and drops malformed ones', async () => {
    const storageDir = makeTmpDir();
    const resultPath = path.join(storageDir, 'recall-result.json');
    const conversationProvenance = {
      source: 'conversation',
      chat_id: 'ambient',
      at: new Date().toISOString(),
      site: null,
      fragment: null,
      conversation: { id: 'conv-fred', title: 'Call with Fred', lines: [3, 5] },
    };
    fs.writeFileSync(
      resultPath,
      JSON.stringify({
        memories: [
          { content: 'Fred: the grant reopens in January.', provenance: conversationProvenance },
          {
            content: 'no reference',
            provenance: { ...conversationProvenance, conversation: undefined },
          },
          {
            content: 'with a site',
            provenance: { ...conversationProvenance, site: 'https://example.com' },
          },
        ],
      })
    );
    const { host } = makeHost({
      storageDir,
      env: {
        ...process.env,
        SKINK_MEMORY_COMMAND: fakeServerCommand(['--recall-result-file', resultPath]),
      },
    });
    await host.start();

    const memories = await host.recallForTurn('session-1', 'query text');
    expect(memories).toEqual([
      { content: 'Fred: the grant reopens in January.', provenance: conversationProvenance },
    ]);
  });

  it('enforces the total character cap across recalled memories', async () => {
    const storageDir = makeTmpDir();
    const resultPath = path.join(storageDir, 'recall-result.json');
    const provenance = {
      source: 'user_turn',
      chat_id: 'earlier-chat',
      at: new Date().toISOString(),
      site: null,
      fragment: null,
    };
    // 5 entries at the per-memory cap (1000 chars) add up to 5000, over the
    // 4000 total cap, so the cap must cut this off before the count cap does.
    const memories = Array.from({ length: 5 }, () => ({
      content: 'y'.repeat(1000),
      provenance,
    }));
    fs.writeFileSync(resultPath, JSON.stringify({ memories }));
    const { host } = makeHost({
      storageDir,
      env: {
        ...process.env,
        SKINK_MEMORY_COMMAND: fakeServerCommand(['--recall-result-file', resultPath]),
      },
    });
    await host.start();

    const result = await host.recallForTurn('session-1', 'query text');
    const totalChars = result.reduce((sum, m) => sum + m.content.length, 0);
    expect(totalChars).toBeLessThanOrEqual(4000);
    expect(result).toHaveLength(4);
  });

  function provenanceAt(at: string) {
    return { source: 'user_turn', chat_id: 'earlier-chat', at, site: null, fragment: null };
  }

  async function hostRecallingFromFile(memories: unknown[]) {
    const storageDir = makeTmpDir();
    const resultPath = path.join(storageDir, 'recall-result.json');
    fs.writeFileSync(resultPath, JSON.stringify({ memories }));
    const { host } = makeHost({
      storageDir,
      env: {
        ...process.env,
        SKINK_MEMORY_COMMAND: fakeServerCommand(['--recall-result-file', resultPath]),
      },
    });
    await host.start();
    return host;
  }

  describe('relevance floor', () => {
    const floor = TURN_RECALL_LIMITS.minScore;
    const at = (day: number) => provenanceAt(`2026-12-0${day}T00:00:00Z`);

    it('sets the floor that keeps most relevant facts and drops most unrelated ones', () => {
      // Chosen from recall scores on a store of model-written facts; see memory.md.
      expect(floor).toBe(0.25);
    });

    it('keeps out of a turn every memory scoring under the floor', async () => {
      const relevant = { content: 'The user does not eat meat.', provenance: at(1), score: 0.41 };
      const atFloor = { content: 'The user only has a hob.', provenance: at(2), score: floor };
      const weak = { content: 'The user supports Hibs.', provenance: at(3), score: floor - 0.01 };
      const host = await hostRecallingFromFile([relevant, atFloor, weak]);

      expect(await host.recallForTurn('session-1', 'what should I cook?')).toEqual([
        atFloor,
        relevant,
      ]);
    });

    it('adds nothing to a turn when no memory reaches the floor', async () => {
      const host = await hostRecallingFromFile([
        { content: 'The user supports Hibs.', provenance: at(1), score: 0.2 },
        { content: 'The user grew up in Inverness.', provenance: at(2), score: 0.12 },
      ]);

      expect(await host.recallForTurn('session-1', "what's the capital of Australia?")).toEqual([]);
    });

    it('keeps a memory from a server that sends no score', async () => {
      const unscored = { content: 'The user does not eat meat.', provenance: at(1) };
      const host = await hostRecallingFromFile([unscored]);

      expect(await host.recallForTurn('session-1', 'what should I cook?')).toEqual([unscored]);
    });

    it("leaves the agent's own recall unfiltered", async () => {
      const weak = { content: 'The user supports Hibs.', provenance: at(1), score: 0.1 };
      const host = await hostRecallingFromFile([weak]);

      expect(await host.recallForAgent('session-1', 'football', 3)).toEqual([weak]);
    });
  });

  it('lists recalled memories newest first, so a later memory overrides an earlier one', async () => {
    const date = {
      content: 'Went on a date with Jan, it went great.',
      provenance: provenanceAt('2026-08-01T20:00:00Z'),
    };
    const hike = {
      content: 'I love hiking in the Alps.',
      provenance: provenanceAt('2026-09-01T20:00:00Z'),
    };
    const never = {
      content: "Never bring up Jan again, I don't want anything to do with her.",
      provenance: provenanceAt('2026-11-12T20:00:00Z'),
    };
    const host = await hostRecallingFromFile([date, never, hike]);

    expect(
      await host.recallForTurn('session-1', 'what should I do this weekend with Jan?')
    ).toEqual([never, hike, date]);
    expect(await host.recallForAgent('session-1', 'dating', 5)).toEqual([never, hike, date]);
  });

  it('orders imported memories by when they were imported, alongside typed ones', async () => {
    const typed = {
      content: 'I live in Toronto.',
      provenance: provenanceAt('2026-11-01T00:00:00Z'),
    };
    const imported = {
      content: 'I live in Montreal.',
      provenance: {
        ...provenanceAt('2026-12-07T17:03:12.345136+00:00'),
        source: 'import',
        chat_id: 'import',
      },
    };
    const host = await hostRecallingFromFile([typed, imported]);

    expect(await host.recallForTurn('session-1', 'where do I live?')).toEqual([imported, typed]);
  });

  it("applies the caps in the server's relevance order before listing newest first, so the most relevant memory is never the one cut", async () => {
    const mostRelevant = {
      content: 'Jan '.repeat(195),
      provenance: provenanceAt('2026-02-01T00:00:00Z'),
    };
    const newerNotes = [3, 4, 5, 6].map((month) => ({
      content: `note ${month} `.padEnd(850, '.'),
      provenance: provenanceAt(`2026-0${month}-01T00:00:00Z`),
    }));
    const host = await hostRecallingFromFile([mostRelevant, ...newerNotes]);

    const result = await host.recallForTurn('session-1', 'Jan');
    expect(result.map((memory) => memory.content)).toContain(mostRelevant.content);
    expect(result.at(-1)).toEqual(mostRelevant);
    expect(result.reduce((sum, memory) => sum + memory.content.length, 0)).toBeLessThanOrEqual(
      4000
    );
  });

  it("recallForAgent records what it returns in that session's recalled ledger", async () => {
    const storageDir = makeTmpDir();
    const resultPath = path.join(storageDir, 'recall-result.json');
    const provenance = {
      source: 'user_turn',
      chat_id: 'earlier-chat',
      at: new Date().toISOString(),
      site: null,
      fragment: null,
    };
    fs.writeFileSync(
      resultPath,
      JSON.stringify({ memories: [{ content: 'agent recalled this', provenance }] })
    );
    const { host } = makeHost({
      storageDir,
      env: {
        ...process.env,
        SKINK_MEMORY_COMMAND: fakeServerCommand(['--recall-result-file', resultPath]),
      },
    });
    await host.start();

    const memories = await host.recallForAgent('session-1', 'agent query', 3);
    expect(memories).toEqual([{ content: 'agent recalled this', provenance }]);
    expect(recalledTexts('session-1')).toEqual(['agent recalled this']);
  });

  describe('the message behind a memory the model wrote', () => {
    const fact = 'The user is vegetarian.';
    const said = "oh can you show me vegetarian recipes, i don't eat meat";

    async function hostWithSource(memories: unknown[]) {
      const storageDir = makeTmpDir();
      const resultPath = path.join(storageDir, 'recall-result.json');
      const logPath = path.join(storageDir, 'calls.log');
      fs.writeFileSync(resultPath, JSON.stringify({ memories }));
      const { host } = makeHost({
        storageDir,
        env: {
          ...process.env,
          SKINK_MEMORY_COMMAND: fakeServerCommand([
            '--recall-result-file',
            resultPath,
            '--log',
            logPath,
          ]),
        },
      });
      await host.start();
      const recallArguments = () =>
        readLogLines(logPath)
          .filter((entry) => entry.tool === 'recall')
          .map((entry) => entry.arguments);
      return { host, recallArguments };
    }

    it('reaches the agent only when it asks, and is recorded as recalled text', async () => {
      const provenance = provenanceAt('2026-12-01T00:00:00Z');
      const { host, recallArguments } = await hostWithSource([
        { content: fact, provenance, source: said },
      ]);

      expect(await host.recallForAgent('session-1', 'diet', 3, true)).toEqual([
        { content: fact, provenance, source: said },
      ]);
      expect(recallArguments()).toEqual([{ query: 'diet', top_k: 3, with_source: true }]);
      expect(recalledTexts('session-1')).toEqual([fact, said]);
    });

    it('is never sent with a recall that did not ask for it', async () => {
      const provenance = provenanceAt('2026-12-01T00:00:00Z');
      const { host, recallArguments } = await hostWithSource([
        { content: fact, provenance, source: said },
      ]);

      expect(await host.recallForAgent('session-1', 'diet', 3)).toEqual([
        { content: fact, provenance },
      ]);
      // Another chat: turn recall leaves out what this one already recalled.
      expect(await host.recallForTurn('session-2', 'what should I cook?')).toEqual([
        { content: fact, provenance },
      ]);
      for (const args of recallArguments()) expect(args).not.toHaveProperty('with_source');
      expect(recalledTexts('session-1')).not.toContain(said);
      expect(recalledTexts('session-2')).not.toContain(said);
    });

    it('counts against the per-memory cap, like the memory itself', async () => {
      const provenance = provenanceAt('2026-12-01T00:00:00Z');
      const { host } = await hostWithSource([
        { content: fact, provenance, source: 'x'.repeat(AGENT_RECALL_LIMITS.maxCharsPerMemory) },
      ]);

      expect(await host.recallForAgent('session-1', 'diet', 3, true)).toEqual([]);
    });

    it('drops a memory whose source is not text', async () => {
      const provenance = provenanceAt('2026-12-01T00:00:00Z');
      const { host } = await hostWithSource([{ content: fact, provenance, source: 42 }]);

      expect(await host.recallForAgent('session-1', 'diet', 3, true)).toEqual([]);
    });
  });

  async function hostRecalling(count: number, content: (i: number) => string) {
    const storageDir = makeTmpDir();
    const resultPath = path.join(storageDir, 'recall-result.json');
    const provenance = {
      source: 'user_turn',
      chat_id: 'earlier-chat',
      at: new Date().toISOString(),
      site: null,
      fragment: null,
    };
    const memories = Array.from({ length: count }, (_, i) => ({ content: content(i), provenance }));
    fs.writeFileSync(resultPath, JSON.stringify({ memories }));
    const { host } = makeHost({
      storageDir,
      env: {
        ...process.env,
        SKINK_MEMORY_COMMAND: fakeServerCommand(['--recall-result-file', resultPath]),
      },
    });
    await host.start();
    return host;
  }

  it('recallForAgent returns as many memories as the agent asks for, up to 10', async () => {
    const host = await hostRecalling(12, (i) => `memory ${i}`);

    expect(await host.recallForAgent('session-1', 'query', 10)).toHaveLength(10);
    expect(await host.recallForAgent('session-1', 'query', 8)).toHaveLength(8);
    expect(await host.recallForAgent('session-1', 'query', 3)).toHaveLength(3);
    expect(await host.recallForAgent('session-1', 'query')).toHaveLength(5);
  });

  it('recallForAgent keeps a nonsensical top_k within its limits', async () => {
    const host = await hostRecalling(12, (i) => `memory ${i}`);

    expect(await host.recallForAgent('session-1', 'query', 0)).toHaveLength(1);
    expect(await host.recallForAgent('session-1', 'query', -5)).toHaveLength(1);
    expect(await host.recallForAgent('session-1', 'query', 2.7)).toHaveLength(2);
    expect(await host.recallForAgent('session-1', 'query', 11)).toHaveLength(10);
    expect(await host.recallForAgent('session-1', 'query', NaN)).toHaveLength(5);
    expect(await host.recallForAgent('session-1', 'query', Infinity)).toHaveLength(5);
  });

  it('recallForAgent at the maximum returns ten memories of 1000 characters each', async () => {
    const host = await hostRecalling(10, (i) => `${i}`.padEnd(1000, 'x'));

    const result = await host.recallForAgent('session-1', 'query', 10);
    expect(result.map((memory) => memory.content[0])).toEqual(
      Array.from({ length: 10 }, (_, i) => `${i}`)
    );
  });

  it("turn recall leaves out this chat's own typed messages, which the chat already holds", async () => {
    const own = {
      content: 'what did critics say about the ending?',
      provenance: { ...provenanceAt('2026-12-13T03:00:00Z'), chat_id: 'session-1' },
    };
    const ownBrowsing = {
      content: 'Read three reviews of Whiplash on rogerebert.com.',
      provenance: {
        source: 'observed',
        chat_id: 'session-1',
        at: '2026-12-13T03:05:00Z',
        site: 'https://www.rogerebert.com',
        fragment: null,
      },
    };
    const earlier = {
      content: 'I play the drums.',
      provenance: provenanceAt('2026-12-01T00:00:00Z'),
    };
    const host = await hostRecallingFromFile([own, ownBrowsing, earlier]);

    expect(await host.recallForTurn('session-1', 'the ending')).toEqual([ownBrowsing, earlier]);
    expect(await host.recallForTurn('session-2', 'the ending')).toEqual([
      ownBrowsing,
      own,
      earlier,
    ]);
  });

  it('turn recall leaves out what this chat was already given, and fills from further down', async () => {
    const host = await hostRecalling(8, (i) => `memory ${i}`);

    const first = await host.recallForTurn('session-1', 'query');
    const second = await host.recallForTurn('session-1', 'query');

    expect(first.map((memory) => memory.content).sort()).toEqual([
      'memory 0',
      'memory 1',
      'memory 2',
      'memory 3',
      'memory 4',
    ]);
    expect(second.map((memory) => memory.content).sort()).toEqual([
      'memory 5',
      'memory 6',
      'memory 7',
    ]);
    expect(await host.recallForTurn('session-1', 'query')).toEqual([]);
    expect(await host.recallForTurn('session-2', 'query')).toHaveLength(5);
  });

  it('recallForTurn keeps its own limit of 5 when the server returns more', async () => {
    const host = await hostRecalling(10, (i) => `memory ${i}`);

    expect(await host.recallForTurn('session-1', 'query')).toHaveLength(5);
  });

  it('recallForAgent returns [] (never throws) when the backend is off or unavailable', async () => {
    const { host } = makeHost({ settings: { backend: 'off' } });
    await host.start();
    await expect(host.recallForAgent('session-1', 'query')).resolves.toEqual([]);
  });

  it('treats a server missing a required tool as unavailable: recall [] and retain is a no-op, never throwing', async () => {
    const storageDir = makeTmpDir();
    const logPath = path.join(storageDir, 'retain.log');
    const { host } = makeHost({
      storageDir,
      env: {
        ...process.env,
        SKINK_MEMORY_COMMAND: fakeServerCommand([
          '--missing-tool',
          'consolidate',
          '--log',
          logPath,
        ]),
      },
    });

    await host.start();
    await expect(host.retainUserTurn('session-1', 'hello')).resolves.toBeUndefined();
    await expect(host.recallForTurn('session-1', 'hello')).resolves.toEqual([]);
    expect(readLogLines(logPath)).toEqual([]);
  });

  it('treats a spawn failure as unavailable, never throwing', async () => {
    const { host } = makeHost({
      env: {
        ...process.env,
        SKINK_MEMORY_COMMAND: JSON.stringify(['/no/such/skink-memory-binary']),
      },
    });

    await expect(host.start()).resolves.toBeUndefined();
    await expect(host.recallForTurn('session-1', 'hello')).resolves.toEqual([]);
    await expect(host.retainUserTurn('session-1', 'hello')).resolves.toBeUndefined();
  });

  it('never spawns when the backend is goose', async () => {
    const { host } = makeHost({
      settings: { backend: 'goose' },
      env: { ...process.env, SKINK_MEMORY_COMMAND: JSON.stringify(['/no/such/binary']) },
    });
    await host.start();
    // Spawning the bogus command would make start() settle into 'unavailable'
    // the same way a real spawn failure would; disabled backends never try.
    await expect(host.recallForTurn('session-1', 'hello')).resolves.toEqual([]);
    await expect(host.retainUserTurn('session-1', 'hello')).resolves.toBeUndefined();
  });

  it('never spawns when the backend is off', async () => {
    const { host } = makeHost({
      settings: { backend: 'off' },
      env: { ...process.env, SKINK_MEMORY_COMMAND: JSON.stringify(['/no/such/binary']) },
    });
    await host.start();
    await expect(host.recallForTurn('session-1', 'hello')).resolves.toEqual([]);
    await expect(host.retainUserTurn('session-1', 'hello')).resolves.toBeUndefined();
  });

  it('getSettings defaults when nothing is stored', async () => {
    const { host } = makeHost({ readMemorySettings: () => undefined });
    await expect(host.getSettings()).resolves.toEqual({
      backend: DEFAULT_MEMORY_BACKEND,
      mode: DEFAULT_MEMORY_MODE,
    });
  });

  it('getSettings falls back to defaults on invalid stored values', async () => {
    const { host } = makeHost({
      readMemorySettings: () => ({ backend: 'not-a-backend', mode: 'not-a-mode' }),
    });
    await expect(host.getSettings()).resolves.toEqual({
      backend: DEFAULT_MEMORY_BACKEND,
      mode: DEFAULT_MEMORY_MODE,
    });
  });

  it('getSettings passes through valid stored values', async () => {
    const { host } = makeHost({ readMemorySettings: () => ({ backend: 'off', mode: 'tools' }) });
    await expect(host.getSettings()).resolves.toEqual({ backend: 'off', mode: 'tools' });
  });

  it('starts the server once settings switch to milamem, without needing a restart', async () => {
    const storageDir = makeTmpDir();
    const resultPath = path.join(storageDir, 'recall-result.json');
    const provenance = {
      source: 'user_turn',
      chat_id: 'earlier-chat',
      at: new Date().toISOString(),
      site: null,
      fragment: null,
    };
    fs.writeFileSync(
      resultPath,
      JSON.stringify({ memories: [{ content: 'switched on', provenance }] })
    );

    let backend: MemoryBackend = 'goose';
    const { host } = makeHost({
      storageDir,
      readMemorySettings: () => ({ backend, mode: 'turn' }),
      env: {
        ...process.env,
        SKINK_MEMORY_COMMAND: fakeServerCommand(['--recall-result-file', resultPath]),
      },
    });

    await host.start();
    await expect(host.recallForTurn('session-1', 'hello')).resolves.toEqual([]);

    backend = 'milamem';
    // The call right after switching only kicks off the spawn; it must not
    // block the turn on it.
    await expect(host.recallForTurn('session-1', 'hello')).resolves.toEqual([]);
    // start() is idempotent: this awaits the connection the recall above
    // just kicked off, rather than starting a second one.
    await host.start();

    await expect(host.recallForTurn('session-1', 'hello')).resolves.toEqual([
      { content: 'switched on', provenance },
    ]);
  });

  it('stops the server when the backend is switched away from milamem', async () => {
    const storageDir = makeTmpDir();
    const pidFile = path.join(storageDir, 'server.pid');
    let backend: MemoryBackend = 'milamem';
    const { host } = makeHost({
      storageDir,
      readMemorySettings: () => ({ backend, mode: 'turn' }),
      env: { ...process.env, SKINK_MEMORY_COMMAND: fakeServerCommand(['--pid-file', pidFile]) },
    });
    await host.start();
    const pid = Number(fs.readFileSync(pidFile, 'utf8'));
    expect(isAlive(pid)).toBe(true);

    backend = 'off';
    await host.applySettings();

    await expect.poll(() => isAlive(pid), { timeout: 3000 }).toBe(false);
  });

  it('stops a server that finishes connecting after the backend was switched away', async () => {
    const storageDir = makeTmpDir();
    const pidFile = path.join(storageDir, 'server.pid');
    let backend: MemoryBackend = 'milamem';
    const { host } = makeHost({
      storageDir,
      readMemorySettings: () => ({ backend, mode: 'turn' }),
      env: {
        ...process.env,
        SKINK_MEMORY_COMMAND: fakeServerCommand(['--pid-file', pidFile, '--init-delay-ms', '500']),
      },
    });
    const starting = host.start();
    backend = 'off';
    await host.applySettings();
    await starting;

    const pid = Number(fs.readFileSync(pidFile, 'utf8'));
    await expect.poll(() => isAlive(pid), { timeout: 3000 }).toBe(false);
  });

  it('starts one fresh server after switching away and back, once the old one has closed', async () => {
    const storageDir = makeTmpDir();
    const resultPath = path.join(storageDir, 'recall-result.json');
    const pidFile = path.join(storageDir, 'server.pid');
    const provenance = {
      source: 'user_turn',
      chat_id: 'earlier-chat',
      at: new Date().toISOString(),
      site: null,
      fragment: null,
    };
    fs.writeFileSync(
      resultPath,
      JSON.stringify({ memories: [{ content: 'back on', provenance }] })
    );
    let backend: MemoryBackend = 'milamem';
    const { host } = makeHost({
      storageDir,
      readMemorySettings: () => ({ backend, mode: 'turn' }),
      env: {
        ...process.env,
        SKINK_MEMORY_COMMAND: fakeServerCommand([
          '--recall-result-file',
          resultPath,
          '--pid-file',
          pidFile,
          '--linger-ms',
          '1000',
        ]),
      },
    });
    await host.start();
    const firstPid = Number(fs.readFileSync(pidFile, 'utf8'));

    backend = 'off';
    const stopping = host.applySettings();
    backend = 'milamem';
    await host.applySettings();
    await host.start();
    await stopping;

    expect(fs.existsSync(`${pidFile}.overlap`)).toBe(false);
    expect(isAlive(firstPid)).toBe(false);
    expect(Number(fs.readFileSync(pidFile, 'utf8'))).not.toBe(firstPid);
    await expect(host.recallForTurn('session-1', 'hello')).resolves.toEqual([
      { content: 'back on', provenance },
    ]);
  });

  it('never retries a connection that was already found unavailable, even after a settings read', async () => {
    const { host } = makeHost({
      env: { ...process.env, SKINK_MEMORY_COMMAND: JSON.stringify(['/no/such/binary']) },
    });
    await host.start();
    await expect(host.recallForTurn('session-1', 'hello')).resolves.toEqual([]);
    // A second call must not spawn the bogus command again (it would still
    // resolve to [] either way; this only guards against repeated attempts).
    await expect(host.recallForTurn('session-1', 'hello')).resolves.toEqual([]);
  });

  it('defaults the connect timeout to something generous enough for a first-run embedding-model install', () => {
    expect(DEFAULT_CONNECT_TIMEOUT_MS).toBeGreaterThanOrEqual(10 * 60 * 1000);
  });

  it('honors an injected short connect timeout instead of always using the SDK default', async () => {
    const storageDir = makeTmpDir();
    const resultPath = path.join(storageDir, 'recall-result.json');
    const provenance = {
      source: 'user_turn',
      chat_id: 'earlier-chat',
      at: new Date().toISOString(),
      site: null,
      fragment: null,
    };
    fs.writeFileSync(
      resultPath,
      JSON.stringify({ memories: [{ content: 'should not see this', provenance }] })
    );
    const { host } = makeHost({
      storageDir,
      connectTimeoutMs: 100,
      env: {
        ...process.env,
        SKINK_MEMORY_COMMAND: fakeServerCommand([
          '--init-delay-ms',
          '2000',
          '--recall-result-file',
          resultPath,
        ]),
      },
    });

    await host.start();
    await expect(host.recallForTurn('session-1', 'hello')).resolves.toEqual([]);
  });

  it('still connects when startup is slow but within the connect timeout', async () => {
    const storageDir = makeTmpDir();
    const resultPath = path.join(storageDir, 'recall-result.json');
    const provenance = {
      source: 'user_turn',
      chat_id: 'earlier-chat',
      at: new Date().toISOString(),
      site: null,
      fragment: null,
    };
    fs.writeFileSync(
      resultPath,
      JSON.stringify({ memories: [{ content: 'slow but fine', provenance }] })
    );
    const { host } = makeHost({
      storageDir,
      connectTimeoutMs: 10_000,
      env: {
        ...process.env,
        SKINK_MEMORY_COMMAND: fakeServerCommand([
          '--init-delay-ms',
          '300',
          '--recall-result-file',
          resultPath,
        ]),
      },
    });

    await host.start();
    await expect(host.recallForTurn('session-1', 'hello')).resolves.toEqual([
      { content: 'slow but fine', provenance },
    ]);
  });

  it('drains the child process stderr instead of letting a large burst block it', async () => {
    const storageDir = makeTmpDir();
    const resultPath = path.join(storageDir, 'recall-result.json');
    const provenance = {
      source: 'user_turn',
      chat_id: 'earlier-chat',
      at: new Date().toISOString(),
      site: null,
      fragment: null,
    };
    // A real memory, not [], so a connection that failed outright (the
    // undrained child crashing or stalling past the timeout) is
    // distinguishable from one that genuinely recalled nothing.
    fs.writeFileSync(
      resultPath,
      JSON.stringify({ memories: [{ content: 'still alive', provenance }] })
    );
    const { host } = makeHost({
      storageDir,
      // Bounds how long an undrained child can stall this test; the real
      // default (15 minutes) is for production first-runs, not this test.
      connectTimeoutMs: 5000,
      env: {
        ...process.env,
        SKINK_MEMORY_COMMAND: fakeServerCommand([
          '--stderr-bytes',
          '300000',
          '--recall-result-file',
          resultPath,
        ]),
      },
    });

    await host.start();
    await expect(host.recallForTurn('session-1', 'hello')).resolves.toEqual([
      { content: 'still alive', provenance },
    ]);
  });
});

async function childEnvKeys(env: Record<string, string | undefined>): Promise<string[]> {
  const storageDir = makeTmpDir();
  const envFile = path.join(storageDir, 'env.json');
  const { host } = makeHost({
    storageDir,
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      ...env,
      SKINK_MEMORY_COMMAND: fakeServerCommand(['--env-keys-file', envFile]),
    },
  });
  await host.start();
  return JSON.parse(fs.readFileSync(envFile, 'utf8'));
}

describe('agent maps in the memory server', realServer, () => {
  const SHOP = 'https://shop.example';
  const BODY = { version: 1, sections: [{ id: 'events', title: 'Events', url: '/events' }] };

  it('stores a map with main-built provenance, lists it and deletes it', async () => {
    const storageDir = makeTmpDir();
    const logPath = path.join(storageDir, 'maps.log');
    const { host } = makeHost({
      storageDir,
      env: { ...process.env, SKINK_MEMORY_COMMAND: fakeServerCommand(['--log', logPath]) },
    });
    await host.start();

    expect(await host.putMap('session-9', SHOP, BODY, 'app_learned')).toBe(true);
    const [entry] = readLogLines(logPath);
    expect(entry.arguments).toEqual({ origin: SHOP, body: BODY });
    expect(entry.provenance).toMatchObject({ source: 'app_learned', chat_id: 'session-9' });
    expect(Date.parse((entry.provenance as { at: string }).at)).not.toBeNaN();

    expect(await host.listMaps()).toEqual({ [SHOP]: BODY });
    expect(await host.deleteMap(SHOP)).toBe(true);
    expect(await host.listMaps()).toEqual({});
  });

  it("stores one of the agent's own site tools as its own record, with main-built provenance", async () => {
    const storageDir = makeTmpDir();
    const logPath = path.join(storageDir, 'tools.log');
    const { host } = makeHost({
      storageDir,
      env: { ...process.env, SKINK_MEMORY_COMMAND: fakeServerCommand(['--log', logPath]) },
    });
    await host.start();
    const tool = { code: 'return 1;', inputSchema: { type: 'object' } };
    expect(await host.putSiteTool('session-9', SHOP, 'search_catalog', tool)).toBe(true);
    const [entry] = readLogLines(logPath);
    expect(entry.arguments).toEqual({ origin: SHOP, name: 'search_catalog', body: tool });
    expect(entry.provenance).toMatchObject({ source: 'agent_saved', chat_id: 'session-9' });
    expect(await host.getSiteTool(SHOP, 'search_catalog')).toEqual(tool);
    expect(await host.deleteSiteTool(SHOP, 'search_catalog')).toBe(true);
    expect(await host.getSiteTool(SHOP, 'search_catalog')).toBeNull();
  });

  it('refuses a source the app may not claim, without reaching the server', async () => {
    const storageDir = makeTmpDir();
    const logPath = path.join(storageDir, 'maps.log');
    const { host } = makeHost({
      storageDir,
      env: { ...process.env, SKINK_MEMORY_COMMAND: fakeServerCommand(['--log', logPath]) },
    });
    await host.start();
    expect(await host.putMap('s', SHOP, BODY, 'import' as never)).toBe(false);
    expect(readLogLines(logPath)).toEqual([]);
  });

  it('has no maps, and keeps none, while memory is off', async () => {
    const { host } = makeHost({ settings: { backend: 'off' } });
    expect(await host.listMaps()).toBeNull();
    expect(await host.putMap('s', SHOP, BODY, 'app_learned')).toBe(false);
    expect(await host.deleteMap(SHOP)).toBe(false);
  });

  it('has no maps when the memory server lacks the map tools, while memory still works', async () => {
    const storageDir = makeTmpDir();
    const logPath = path.join(storageDir, 'maps.log');
    const { host } = makeHost({
      storageDir,
      env: {
        ...process.env,
        SKINK_MEMORY_COMMAND: fakeServerCommand(['--log', logPath, '--missing-tool', 'map_list']),
      },
    });
    await host.start();
    expect(await host.listMaps()).toBeNull();
    expect(await host.putMap('s', SHOP, BODY, 'app_learned')).toBe(false);
    await host.retainUserTurn('s', 'still remembered');
    expect(readLogLines(logPath).map((e) => e.tool)).toEqual(['retain']);
  });
});

describe('memory server environment', () => {
  it('gives the server no provider, model or key, whatever goose is set to', async () => {
    const keys = await childEnvKeys({
      GOOSE_PROVIDER: 'anthropic',
      GOOSE_MODEL: 'claude-x',
      ANTHROPIC_API_KEY: 'test-key',
      OPENAI_API_KEY: 'test-key',
      OLLAMA_HOST: 'http://127.0.0.1:11434',
    });
    for (const name of [
      'GOOSE_PROVIDER',
      'GOOSE_MODEL',
      'ANTHROPIC_API_KEY',
      'OPENAI_API_KEY',
      'OLLAMA_HOST',
    ]) {
      expect(keys).not.toContain(name);
    }
    expect(keys).toContain('HF_HOME');
  });

  it("starts the server to think with the app's model", () => {
    const command = buildMemoryCommand({
      env: { GOOSE_PROVIDER: 'ollama', GOOSE_MODEL: 'llama3' },
      storageDir: '/data/skink-memory',
      isPackaged: true,
      installedServer: '/runtime/bin/skink-memory',
    });
    const args = command?.args ?? [];
    expect(args[args.indexOf('--llm') + 1]).toBe('client');
    expect(args.join(' ')).not.toContain('llama3');
  });
});

describe("the memory server thinks with the app's model", realServer, () => {
  function sampleOnRetain(): { logPath: string; env: Record<string, string | undefined> } {
    const logPath = path.join(makeTmpDir(), 'server.log');
    return {
      logPath,
      env: {
        ...process.env,
        SKINK_MEMORY_COMMAND: fakeServerCommand(['--log', logPath, '--sample-on-retain', '1']),
      },
    };
  }

  it("answers the server's model requests with the app's model", async () => {
    const { logPath, env } = sampleOnRetain();
    const complete = vi.fn(async () => '{"relationship": "unrelated"}');
    const { host } = makeHost({ env, complete });
    await host.start();
    await host.retainUserTurn('s', 'I like green');

    await waitUntil(() => readLogLines(logPath).some((e) => e.tool === 'sample'));
    expect(complete).toHaveBeenCalledWith({
      system: 'judge',
      messages: [{ role: 'user', text: 'I like green' }],
    });
    expect(readLogLines(logPath).find((e) => e.tool === 'sample')).toMatchObject({
      sampling: true,
      reply: '{"relationship": "unrelated"}',
    });
  });

  it('waits for a retain longer than the server waits for the model', async () => {
    const callTool = vi.spyOn(Client.prototype, 'callTool');
    const { host } = makeHost({
      env: { ...process.env, SKINK_MEMORY_COMMAND: fakeServerCommand([]) },
    });
    await host.start();
    await host.retainUserTurn('s', 'I like green');
    const retainCall = callTool.mock.calls.find(([params]) => params.name === 'retain');
    // distro/memory's sampling.py waits up to 90 seconds for the model, and a
    // retain can queue behind another that's waiting.
    expect(retainCall?.[2]?.timeout).toBeGreaterThan(2 * 90_000);
    callTool.mockRestore();
  });

  it("tells the server no model answered when the app's model fails", async () => {
    const { logPath, env } = sampleOnRetain();
    const complete = vi.fn(async () => {
      throw new Error('provider says no: account 1234');
    });
    const { host } = makeHost({ env, complete });
    await host.start();
    await host.retainUserTurn('s', 'I like green');

    await waitUntil(() => readLogLines(logPath).some((e) => e.tool === 'sample'));
    const sample = readLogLines(logPath).find((e) => e.tool === 'sample');
    expect(sample?.error).toBeTruthy();
    // The provider's own error can name the user's account.
    expect(String(sample?.error)).not.toContain('1234');
  });

  it('offers the server no model when the app has none to give', async () => {
    const { logPath, env } = sampleOnRetain();
    const { host } = makeHost({ env });
    await host.start();
    await host.retainUserTurn('s', 'I like green');

    await waitUntil(() => readLogLines(logPath).some((e) => e.tool === 'sample'));
    expect(readLogLines(logPath).find((e) => e.tool === 'sample')).toMatchObject({
      sampling: false,
    });
  });
});

function fakeRuntime(initial: MemoryRuntimeStatus['state'], serverBinary: string) {
  let current: MemoryRuntimeStatus =
    initial === 'installing' ? { state: 'installing', step: 'packages' } : { state: initial };
  const listeners = new Set<(status: MemoryRuntimeStatus) => void>();
  const runtime: MemoryRuntime & { become: (status: MemoryRuntimeStatus) => void } = {
    status: () => current,
    serverBinary: () => serverBinary,
    ensureInstalled: vi.fn(() => {
      if (current.state === 'not-installed')
        runtime.become({ state: 'installing', step: 'python' });
    }),
    retry: vi.fn(),
    cancel: vi.fn(async () => runtime.become({ state: 'not-installed' })),
    onStatus: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    become: (status) => {
      current = status;
      for (const listener of listeners) listener(status);
    },
  };
  return runtime;
}

function installedServerScript(dir: string, logPath: string): string {
  const script = path.join(dir, 'skink-memory');
  fs.writeFileSync(
    script,
    `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(FIXTURE_PATH)} --log ${JSON.stringify(logPath)} "$@"\n`
  );
  fs.chmodSync(script, 0o755);
  return script;
}

async function waitUntil(check: () => boolean | Promise<boolean>, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error('timed out');
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

describe('memory in a packaged app', realServer, () => {
  it("runs the installed runtime's server, with no uv or repo checkout", async () => {
    const storageDir = makeTmpDir();
    const logPath = path.join(storageDir, 'retain.log');
    const runtime = fakeRuntime('installed', installedServerScript(makeTmpDir(), logPath));
    const { host } = makeHost({
      storageDir,
      isPackaged: true,
      runtime,
      settings: { backend: 'milamem' },
      env: { PATH: '/usr/bin:/bin', HOME: os.homedir() },
    });

    await host.start();
    await host.retainUserTurn('session-1', 'remember this');

    expect(readLogLines(logPath)).toHaveLength(1);
    expect(runtime.ensureInstalled).not.toHaveBeenCalled();
  });

  it('turning memory on starts the install, and memory comes up by itself when it finishes', async () => {
    const storageDir = makeTmpDir();
    const logPath = path.join(storageDir, 'retain.log');
    const runtime = fakeRuntime('not-installed', installedServerScript(makeTmpDir(), logPath));
    const { host } = makeHost({
      storageDir,
      isPackaged: true,
      runtime,
      settings: { backend: 'milamem' },
      env: { PATH: '/usr/bin:/bin', HOME: os.homedir() },
    });

    await host.start();
    expect(runtime.ensureInstalled).toHaveBeenCalledTimes(1);
    await host.retainUserTurn('session-1', 'too early');
    expect(readLogLines(logPath)).toHaveLength(0);

    runtime.become({ state: 'installed' });

    await waitUntil(async () => (await host.getStatus()) === 'ready');
    await host.retainUserTurn('session-1', 'remember this');
    expect(readLogLines(logPath).map((entry) => entry.arguments)).toEqual([
      { content: 'remember this' },
    ]);
  });

  it('never installs anything while memory is off', async () => {
    const runtime = fakeRuntime('not-installed', '/nonexistent');
    const { host } = makeHost({ isPackaged: true, runtime, settings: { backend: 'off' } });

    await host.start();
    await host.recallForTurn('session-1', 'anything');

    expect(runtime.ensureInstalled).not.toHaveBeenCalled();
  });

  it('turning memory off during the install stops the download', async () => {
    const settings: MemorySettings = { backend: 'milamem', mode: 'turn' };
    const runtime = fakeRuntime('not-installed', '/nonexistent');
    const { host } = makeHost({ isPackaged: true, runtime, readMemorySettings: () => settings });

    await host.start();
    expect(runtime.status().state).toBe('installing');

    settings.backend = 'off';
    await host.applySettings();

    expect(runtime.cancel).toHaveBeenCalledTimes(1);
  });

  it('a failed install waits for Retry instead of starting again on every turn', async () => {
    const runtime = fakeRuntime('failed', '/nonexistent');
    const { host } = makeHost({ isPackaged: true, runtime, settings: { backend: 'milamem' } });

    await host.start();
    await host.recallForTurn('session-1', 'one');
    await host.recallForTurn('session-1', 'two');

    expect(runtime.retry).not.toHaveBeenCalled();
    expect(runtime.status().state).toBe('failed');
  });
});

describe('memory state for Settings and onboarding', () => {
  it('starts off in a packaged app until the person chooses, and keeps the repo default otherwise', () => {
    expect(withPackagedDefault(undefined, true)).toEqual({ backend: 'off', mode: 'turn' });
    expect(withPackagedDefault(undefined, false)).toBeUndefined();
    const chosen = { backend: 'milamem', mode: 'both' };
    expect(withPackagedDefault(chosen, true)).toBe(chosen);
  });

  it('reports whether memory is on, the server, and the install', async () => {
    const handlers = new Map<string, (...args: unknown[]) => unknown>();
    const runtime = fakeRuntime('installing', '/nonexistent');
    const { host } = makeHost({ isPackaged: true, runtime, settings: { backend: 'milamem' } });
    registerMemoryIpc(
      { handle: (channel, handler) => handlers.set(channel, handler) },
      host,
      runtime
    );

    expect(await handlers.get('skink-memory:get-state')?.({})).toEqual({
      enabled: true,
      server: 'idle',
      install: { state: 'installing', step: 'packages' },
    });

    runtime.become({ state: 'failed' });
    await handlers.get('skink-memory:retry-install')?.({});
    expect(runtime.retry).toHaveBeenCalledTimes(1);
  });

  it('stays off in a packaged app when the stored choice has no valid backend', () => {
    expect(withPackagedDefault({ mode: 'both' }, true)).toEqual({ backend: 'off', mode: 'both' });
    expect(withPackagedDefault({ backend: 'bogus' }, true)).toEqual({
      backend: 'off',
      mode: 'turn',
    });
  });

  it('does not restart a failed install once memory is turned off', async () => {
    const handlers = new Map<string, (...args: unknown[]) => unknown>();
    const runtime = fakeRuntime('failed', '/nonexistent');
    const { host } = makeHost({ isPackaged: true, runtime, settings: { backend: 'off' } });
    registerMemoryIpc(
      { handle: (channel, handler) => handlers.set(channel, handler) },
      host,
      runtime
    );

    await handlers.get('skink-memory:retry-install')?.({});

    expect(runtime.retry).not.toHaveBeenCalled();
  });

  it('has no install to report when run from the repo', async () => {
    const handlers = new Map<string, (...args: unknown[]) => unknown>();
    const { host } = makeHost({ settings: { backend: 'off' } });
    registerMemoryIpc({ handle: (channel, handler) => handlers.set(channel, handler) }, host);

    expect(await handlers.get('skink-memory:get-state')?.({})).toEqual({
      enabled: false,
      server: 'idle',
      install: null,
    });
  });
});

describe('memoryHost after the server stops unexpectedly', realServer, () => {
  const backoff = { initialMs: 100, maxMs: 400, stableMs: 60_000 };

  function readStarts(startsFile: string): number[] {
    if (!fs.existsSync(startsFile)) return [];
    return fs.readFileSync(startsFile, 'utf8').split('\n').filter(Boolean).map(Number);
  }

  function crashableHost(
    extraArgs: string[] = [],
    backend: () => MemoryBackend = () => 'milamem',
    logger?: MemoryHostOptions['logger'],
    restartBackoff = backoff
  ) {
    const storageDir = makeTmpDir();
    const pidFile = path.join(storageDir, 'server.pid');
    const startsFile = path.join(storageDir, 'starts');
    const resultPath = path.join(storageDir, 'recall-result.json');
    const provenance = {
      source: 'user_turn',
      chat_id: 'earlier-chat',
      at: new Date().toISOString(),
      site: null,
      fragment: null,
    };
    fs.writeFileSync(
      resultPath,
      JSON.stringify({ memories: [{ content: 'remembered', provenance }] })
    );
    const { host } = makeHost({
      storageDir,
      readMemorySettings: () => ({ backend: backend(), mode: 'turn' }),
      restartBackoff,
      logger,
      env: {
        ...process.env,
        SKINK_MEMORY_COMMAND: fakeServerCommand([
          '--pid-file',
          pidFile,
          '--starts-file',
          startsFile,
          '--recall-result-file',
          resultPath,
          ...extraArgs,
        ]),
      },
    });
    return { host, pidFile, startsFile, provenance };
  }

  it('restarts a killed server, and turns go without memory until it is back', async () => {
    const { host, pidFile, startsFile, provenance } = crashableHost();
    await host.start();
    const firstPid = Number(fs.readFileSync(pidFile, 'utf8'));

    process.kill(firstPid, 'SIGKILL');
    await expect.poll(() => host.getStatus(), { timeout: 3000 }).not.toBe('ready');
    expect(await host.getStatus()).toBe('connecting');
    await expect(host.recallForTurn('session-1', 'hello')).resolves.toEqual([]);
    await expect(host.retainUserTurn('session-1', 'while down')).resolves.toBeUndefined();

    await expect.poll(() => host.getStatus(), { timeout: 5000 }).toBe('ready');
    const secondPid = Number(fs.readFileSync(pidFile, 'utf8'));
    expect(secondPid).not.toBe(firstPid);
    expect(isAlive(secondPid)).toBe(true);
    expect(readStarts(startsFile)).toHaveLength(2);
    await expect(host.recallForTurn('session-1', 'hello')).resolves.toEqual([
      { content: 'remembered', provenance },
    ]);
  });

  it('backs off between restarts when the server keeps crashing', async () => {
    const infos: string[] = [];
    const { host, startsFile } = crashableHost(['--exit-after-ms', '50'], () => 'milamem', {
      info: (...args) => infos.push(args.join(' ')),
      error: () => {},
    });
    await host.start();

    await expect
      .poll(() => readStarts(startsFile).length, { timeout: 20_000 })
      .toBeGreaterThanOrEqual(5);
    const delays = infos
      .map((line) => /restarting the memory server in (\d+)ms/.exec(line)?.[1])
      .filter(Boolean)
      .map(Number);
    expect(delays.slice(0, 4)).toEqual([100, 200, 400, 400]);
    const starts = readStarts(startsFile);
    for (let i = 1; i < 4; i += 1) {
      expect(starts[i] - starts[i - 1]).toBeGreaterThanOrEqual(delays[i - 1]);
    }
  }, 30_000);

  it('restarts promptly again after a server that stayed up crashes, and backs off only in a loop', async () => {
    const infos: string[] = [];
    const { host, pidFile } = crashableHost(
      [],
      () => 'milamem',
      { info: (...args) => infos.push(args.join(' ')), error: () => {} },
      { initialMs: 100, maxMs: 400, stableMs: 1000 }
    );
    const delays = () =>
      infos
        .map((line) => /restarting the memory server in (\d+)ms/.exec(line)?.[1])
        .filter(Boolean)
        .map(Number);
    const killAndAwaitRestart = async (count: number) => {
      process.kill(Number(fs.readFileSync(pidFile, 'utf8')), 'SIGKILL');
      await expect.poll(() => delays().length, { timeout: 5000 }).toBe(count);
      await expect.poll(() => host.getStatus(), { timeout: 10_000 }).toBe('ready');
    };
    await host.start();

    await killAndAwaitRestart(1);
    await killAndAwaitRestart(2);
    await new Promise((resolve) => setTimeout(resolve, 1200));
    await killAndAwaitRestart(3);

    expect(delays()).toEqual([100, 200, 100]);
  }, 40_000);

  it('closes a restarting server when the app stops before it is up, and restarts nothing', async () => {
    const { host, pidFile, startsFile } = crashableHost(['--init-delay-ms', '500']);
    await host.start();
    const firstPid = Number(fs.readFileSync(pidFile, 'utf8'));

    process.kill(firstPid, 'SIGKILL');
    await expect.poll(() => readStarts(startsFile).length, { timeout: 5000 }).toBe(2);
    const secondPid = Number(fs.readFileSync(pidFile, 'utf8'));
    await host.stop();

    await expect.poll(() => isAlive(secondPid), { timeout: 5000 }).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(readStarts(startsFile)).toHaveLength(2);
    expect(await host.getStatus()).not.toBe('ready');
  }, 15_000);

  it('keeps backing off when a restart itself fails, and recovers once the server starts again', async () => {
    const storageDir = makeTmpDir();
    const pidFile = path.join(storageDir, 'server.pid');
    let command = fakeServerCommand(['--pid-file', pidFile]);
    const env: Record<string, string | undefined> = { ...process.env };
    Object.defineProperty(env, 'SKINK_MEMORY_COMMAND', { get: () => command, enumerable: true });
    const { host } = makeHost({ storageDir, env, restartBackoff: backoff });
    await host.start();
    const firstPid = Number(fs.readFileSync(pidFile, 'utf8'));

    command = JSON.stringify(['/no/such/binary']);
    process.kill(firstPid, 'SIGKILL');
    await expect.poll(() => host.getStatus(), { timeout: 3000 }).not.toBe('ready');
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(await host.getStatus()).not.toBe('ready');

    command = fakeServerCommand(['--pid-file', pidFile]);
    await expect.poll(() => host.getStatus(), { timeout: 5000 }).toBe('ready');
    expect(Number(fs.readFileSync(pidFile, 'utf8'))).not.toBe(firstPid);
  });

  it('never restarts a server that the app stopped itself', async () => {
    const { host, pidFile, startsFile } = crashableHost();
    await host.start();
    const pid = Number(fs.readFileSync(pidFile, 'utf8'));

    await host.stop();
    await expect.poll(() => isAlive(pid), { timeout: 3000 }).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 500));

    expect(readStarts(startsFile)).toHaveLength(1);
  });

  it('never restarts a server stopped by switching memory away from milamem', async () => {
    let backend: MemoryBackend = 'milamem';
    const { host, pidFile, startsFile } = crashableHost([], () => backend);
    await host.start();
    const pid = Number(fs.readFileSync(pidFile, 'utf8'));

    backend = 'off';
    await host.applySettings();
    await expect.poll(() => isAlive(pid), { timeout: 3000 }).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 500));

    expect(readStarts(startsFile)).toHaveLength(1);
    expect(await host.getStatus()).toBe('disabled');
  });

  it('cancels a pending restart when memory is switched away while it waits', async () => {
    let backend: MemoryBackend = 'milamem';
    const { host, pidFile, startsFile } = crashableHost([], () => backend);
    await host.start();

    process.kill(Number(fs.readFileSync(pidFile, 'utf8')), 'SIGKILL');
    await expect.poll(() => host.getStatus(), { timeout: 3000 }).toBe('connecting');
    backend = 'off';
    await host.applySettings();
    await new Promise((resolve) => setTimeout(resolve, 500));

    expect(readStarts(startsFile)).toHaveLength(1);
    expect(await host.getStatus()).toBe('disabled');
  });
});
