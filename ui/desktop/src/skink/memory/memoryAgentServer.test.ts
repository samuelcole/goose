// Exercises the agent's memory endpoint over real HTTP with the MCP SDK's
// own client, the way goose itself will reach it. MemoryAgentOwner fakes
// stand in for Electron's WebContents. The fake host mimics memoryHost.ts's
// recallForAgent closely enough (it also records into recalledLedger) to
// prove the server threads a call through to the right session's host.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { request as httpRequest } from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  attachSession,
  RECALL_TOOL_NAME,
  stopMemoryAgentServerForTests,
  type AgentRecallHost,
  type MemoryAgentOwner,
} from './memoryAgentServer';
import { noteRecalled, recalledTexts, resetRecalledLedgerForTests } from './recalledLedger';
import { AGENT_RECALL_LIMITS, type MemoryProvenance, type RecalledMemory } from './types';

function fakeOwner(id: number): MemoryAgentOwner & {
  destroyedListeners: Array<() => void>;
  destroy: () => void;
} {
  let destroyed = false;
  const destroyedListeners: Array<() => void> = [];
  return {
    id,
    isDestroyed: () => destroyed,
    once: (event, listener) => {
      if (event === 'destroyed') destroyedListeners.push(listener);
    },
    destroyedListeners,
    destroy: () => {
      destroyed = true;
      for (const listener of destroyedListeners) listener();
    },
  };
}

const PROVENANCE: MemoryProvenance = {
  source: 'user_turn',
  chat_id: 'chat-abc',
  at: '2026-01-01T00:00:00.000Z',
  site: null,
  fragment: null,
};

type RecallCall = { sessionId: string; query: string; topK?: number; withSource?: boolean };

function fakeHost(result: RecalledMemory[] = []): AgentRecallHost & { calls: RecallCall[] } {
  const calls: RecallCall[] = [];
  return {
    calls,
    recallForAgent: vi.fn(
      async (sessionId: string, query: string, topK?: number, withSource?: boolean) => {
        calls.push(
          withSource === undefined
            ? { sessionId, query, topK }
            : { sessionId, query, topK, withSource }
        );
        recordRecalled(sessionId, result);
        return result;
      }
    ),
  };
}

// Mimics the one side effect memoryHost.ts's real recallForAgent has that
// this test needs to observe: recording what it returned for that session.
function recordRecalled(sessionId: string, result: RecalledMemory[]): void {
  if (result.length === 0) return;
  noteRecalled(
    sessionId,
    result.map((memory) => memory.content)
  );
}

async function connectClient(url: string, token: string): Promise<Client> {
  const transport = new StreamableHTTPClientTransport(new URL(url), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  const client = new Client({ name: 'test-client', version: '0.0.1' });
  await client.connect(transport);
  return client;
}

function rawPost(url: string, headers: Record<string, string>, body: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(url, { method: 'POST', headers }, (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.on('error', reject);
    req.end(body);
  });
}

const LIST_TOOLS = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });

describe('memoryAgentServer', () => {
  afterEach(() => {
    stopMemoryAgentServerForTests();
    resetRecalledLedgerForTests();
    vi.restoreAllMocks();
  });

  it('offers exactly one tool: recall', async () => {
    const { url, token } = await attachSession('s1', fakeOwner(1), fakeHost());
    const client = await connectClient(url, token);
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name)).toEqual([RECALL_TOOL_NAME]);
  });

  it("returns memories with provenance and records them in that session's recalled ledger", async () => {
    const memories: RecalledMemory[] = [{ content: 'likes tea', provenance: PROVENANCE }];
    const host = fakeHost(memories);
    const { url, token } = await attachSession('s1', fakeOwner(1), host);
    const client = await connectClient(url, token);

    const result = await client.callTool({
      name: RECALL_TOOL_NAME,
      arguments: { query: 'what drink?' },
    });

    expect(result.isError).toBe(false);
    expect(result.structuredContent).toEqual({
      memories: [{ content: 'likes tea', provenance: PROVENANCE }],
    });
    const text = (result.content as Array<{ type: string; text: string }>)[0].text;
    expect(text).toContain('likes tea');
    expect(text).toContain(PROVENANCE.chat_id);
    expect(text).toContain(PROVENANCE.at);
    expect(host.calls).toEqual([{ sessionId: 's1', query: 'what drink?', topK: undefined }]);
    expect(recalledTexts('s1')).toEqual(['likes tea']);
  });

  it("returns the message behind a memory, as the user's own words, when asked", async () => {
    const said = "oh can you show me vegetarian recipes, i don't eat meat";
    const memories: RecalledMemory[] = [
      { content: 'The user is vegetarian.', provenance: PROVENANCE, source: said },
    ];
    const host = fakeHost(memories);
    const { url, token } = await attachSession('s1', fakeOwner(1), host);
    const client = await connectClient(url, token);

    const result = await client.callTool({
      name: RECALL_TOOL_NAME,
      arguments: { query: 'diet', with_source: true },
    });

    expect(result.isError).toBe(false);
    expect(result.structuredContent).toEqual({ memories });
    const text = (result.content as Array<{ type: string; text: string }>)[0].text;
    expect(text).toContain('The user is vegetarian.');
    expect(text).toContain(`The user's own words: ${JSON.stringify(said)}`);
    expect(host.calls).toEqual([
      { sessionId: 's1', query: 'diet', topK: undefined, withSource: true },
    ]);
  });

  it('advertises with_source, and refuses it when it is not a boolean', async () => {
    const host = fakeHost();
    const { url, token } = await attachSession('s1', fakeOwner(1), host);
    const client = await connectClient(url, token);
    const { tools } = await client.listTools();
    const properties = (tools[0].inputSchema as { properties: Record<string, { type: string }> })
      .properties;
    expect(properties.with_source.type).toBe('boolean');

    const result = await client.callTool({
      name: RECALL_TOOL_NAME,
      arguments: { query: 'diet', with_source: 'yes' },
    });
    expect(result.isError).toBe(true);
    expect(host.recallForAgent).not.toHaveBeenCalled();
  });

  it("keeps each session's endpoint reachable only with its own token", async () => {
    const a = await attachSession('session-a', fakeOwner(1), fakeHost());
    const b = await attachSession('session-b', fakeOwner(2), fakeHost());

    await expect(connectClient(b.url, a.token)).rejects.toBeDefined();

    const noToken = await fetch(a.url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: LIST_TOOLS,
    });
    expect(noToken.status).toBe(401);

    const wrongPath = await fetch(
      `http://127.0.0.1:${new URL(a.url).port}/memory-agent/not-a-real-path/mcp`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          authorization: `Bearer ${a.token}`,
        },
        body: LIST_TOOLS,
      }
    );
    expect(wrongPath.status).toBe(404);
  });

  it('refuses requests a web page could make: any Origin, or a Host other than the loopback address', async () => {
    const { url, token } = await attachSession('s1', fakeOwner(1), fakeHost());
    const base = {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      authorization: `Bearer ${token}`,
    };
    expect(await rawPost(url, { ...base, origin: 'https://evil.example' }, LIST_TOOLS)).toBe(403);
    expect(
      await rawPost(url, { ...base, host: `evil.example:${new URL(url).port}` }, LIST_TOOLS)
    ).toBe(403);
  });

  it('advertises the same top_k maximum the host honours, and refuses more', async () => {
    const host = fakeHost();
    const { url, token } = await attachSession('s1', fakeOwner(1), host);
    const client = await connectClient(url, token);

    const { tools } = await client.listTools();
    const topK = (tools[0].inputSchema.properties as Record<string, { maximum?: number }>).top_k;
    expect(topK.maximum).toBe(AGENT_RECALL_LIMITS.maxMemories);

    const atMax = await client.callTool({
      name: RECALL_TOOL_NAME,
      arguments: { query: 'hi', top_k: AGENT_RECALL_LIMITS.maxMemories },
    });
    expect(atMax.isError).toBe(false);
    const overMax = await client.callTool({
      name: RECALL_TOOL_NAME,
      arguments: { query: 'hi', top_k: AGENT_RECALL_LIMITS.maxMemories + 1 },
    });
    expect(overMax.isError).toBe(true);
    expect(host.calls).toEqual([
      { sessionId: 's1', query: 'hi', topK: AGENT_RECALL_LIMITS.maxMemories },
    ]);
  });

  it('rejects arguments outside the schema (extra properties, provenance, site)', async () => {
    const host = fakeHost();
    const { url, token } = await attachSession('s1', fakeOwner(1), host);
    const client = await connectClient(url, token);

    const result = await client.callTool({
      name: RECALL_TOOL_NAME,
      arguments: { query: 'hi', provenance: { source: 'user_turn' }, site: 'evil.example' },
    });

    expect(result.isError).toBe(true);
    expect(host.recallForAgent).not.toHaveBeenCalled();
  });

  it('rejects a call to any tool other than recall', async () => {
    const { url, token } = await attachSession('s1', fakeOwner(1), fakeHost());
    const client = await connectClient(url, token);

    const result = await client.callTool({ name: 'retain', arguments: { content: 'nope' } });
    expect(result.isError).toBe(true);
  });

  it('never returns an error, and never exposes internals, when the host has nothing to say', async () => {
    const host = fakeHost([]);
    const { url, token } = await attachSession('s1', fakeOwner(1), host);
    const client = await connectClient(url, token);

    const result = await client.callTool({ name: RECALL_TOOL_NAME, arguments: { query: 'hi' } });

    expect(result.isError).toBe(false);
    expect(result.structuredContent).toEqual({ memories: [] });
    const text = (result.content as Array<{ type: string; text: string }>)[0].text;
    expect(text.toLowerCase()).not.toContain('error');
    expect(text.toLowerCase()).not.toContain('stack');
  });

  it('drops a binding and its endpoint when the owning renderer is destroyed', async () => {
    const owner = fakeOwner(1);
    const { url, token } = await attachSession('s1', owner, fakeHost());
    await connectClient(url, token);

    owner.destroy();

    await expect(
      fetch(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          authorization: `Bearer ${token}`,
        },
        body: LIST_TOOLS,
      })
    ).resolves.toMatchObject({ status: 404 });
  });

  it('re-attaching from the same renderer keeps the binding live', async () => {
    const owner = fakeOwner(1);
    const first = await attachSession('s1', owner, fakeHost());
    const client = await connectClient(first.url, first.token);
    const again = await attachSession('s1', owner, fakeHost());
    expect(again).toEqual(first);
    await expect(client.listTools()).resolves.toMatchObject({
      tools: [{ name: RECALL_TOOL_NAME }],
    });
  });

  it('attaching from another renderer replaces the binding and its token', async () => {
    const first = await attachSession('s1', fakeOwner(1), fakeHost());
    const second = await attachSession('s1', fakeOwner(2), fakeHost());
    expect(second.token).not.toBe(first.token);
    await expect(connectClient(first.url, first.token)).rejects.toThrow();
  });
});
