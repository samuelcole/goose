import { createServer, type Server } from 'node:http';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  deliverGateAnswer,
  getRelayToolInfo,
  openRelay,
  registerSiteRelay,
  stopSiteRelayForTests,
  type RelayOwner,
} from '../siteRelay';

interface GateRequest {
  requestId: string;
  sessionId: string;
  origin: string;
  tool: string;
  args: Record<string, unknown>;
  annotations?: Record<string, unknown>;
  description?: string;
  inputSchema?: unknown;
}

const TOOLS = [
  {
    name: 'search',
    description: 'Searches the site.',
    inputSchema: { type: 'object' },
    annotations: { readOnlyHint: true },
  },
  { name: 'hold', inputSchema: { type: 'object' } },
];

let site: Server;
let siteUrl: string;
let calls: string[];
let useSse: boolean;

function owner() {
  const sent: Array<{ channel: string; payload: unknown }> = [];
  const value: RelayOwner & { sent: typeof sent } = {
    id: 7,
    isDestroyed: () => false,
    once: () => {},
    send: (channel, payload) => sent.push({ channel, payload }),
    sent,
  };
  return value;
}

beforeEach(async () => {
  calls = [];
  useSse = false;
  site = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      const message = JSON.parse(body) as {
        id: number;
        method: string;
        params?: { name?: string };
      };
      const result =
        message.method === 'tools/list'
          ? { tools: TOOLS }
          : { content: [{ type: 'text', text: `did ${message.params?.name}` }] };
      if (message.method === 'tools/call') calls.push(message.params?.name ?? '');
      const reply = JSON.stringify({ jsonrpc: '2.0', id: message.id, result });
      if (useSse) {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.end(`event: message\ndata: ${reply}\n\n`);
      } else {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(reply);
      }
    });
  });
  await new Promise<void>((resolve) => site.listen(0, '127.0.0.1', resolve));
  const address = site.address();
  if (!address || typeof address === 'string') throw new Error('no port');
  siteUrl = `http://127.0.0.1:${address.port}/mcp`;
});

afterEach(async () => {
  stopSiteRelayForTests();
  await new Promise<void>((resolve) => site.close(() => resolve()));
});

async function post(relay: { url: string; token: string }, message: object, signal?: AbortSignal) {
  return fetch(relay.url, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${relay.token}`,
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({ jsonrpc: '2.0', ...message }),
    signal,
  });
}

async function nextGate(window: ReturnType<typeof owner>): Promise<GateRequest> {
  for (let i = 0; i < 100; i++) {
    const found = window.sent.find((s) => s.channel === 'site-relay:gate');
    if (found) {
      window.sent.splice(window.sent.indexOf(found), 1);
      return found.payload as GateRequest;
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('no gate request');
}

describe('the site relay level gate', () => {
  it.each([false, true])(
    'asks the window before a call, with the annotations the site listed (SSE: %s)',
    async (sse) => {
      useSse = sse;
      const window = owner();
      const relay = await openRelay('s1', siteUrl, window);
      const listed = await post(relay, { id: 1, method: 'tools/list' });
      expect(await listed.text()).toContain('"search"');

      const call = post(relay, {
        id: 2,
        method: 'tools/call',
        params: { name: 'search', arguments: { q: 'x' } },
      });
      const gate = await nextGate(window);
      expect(gate).toMatchObject({
        sessionId: 's1',
        origin: new URL(siteUrl).origin,
        tool: 'search',
        args: { q: 'x' },
        annotations: { readOnlyHint: true },
        description: 'Searches the site.',
        inputSchema: { type: 'object' },
      });
      expect(calls).toEqual([]);
      deliverGateAnswer(gate.requestId, { allow: true }, window);
      expect(await (await call).text()).toContain('did search');
      expect(calls).toEqual(['search']);
    }
  );

  it('refuses for the site when the gate says no: the site never hears of it', async () => {
    const window = owner();
    const relay = await openRelay('s1', siteUrl, window);
    await (await post(relay, { id: 1, method: 'tools/list' })).text();

    const call = post(relay, {
      id: 5,
      method: 'tools/call',
      params: { name: 'hold', arguments: {} },
    });
    const gate = await nextGate(window);
    expect(gate.annotations).toBeUndefined();
    deliverGateAnswer(gate.requestId, { allow: false, text: 'The user said no.' }, window);
    const response = await call;
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      jsonrpc: '2.0',
      id: 5,
      result: { content: [{ type: 'text', text: 'The user said no.' }], isError: true },
    });
    expect(calls).toEqual([]);
  });

  it('ignores an answer from another window', async () => {
    const window = owner();
    const relay = await openRelay('s1', siteUrl, window);
    const call = post(relay, {
      id: 3,
      method: 'tools/call',
      params: { name: 'hold', arguments: {} },
    });
    const gate = await nextGate(window);
    deliverGateAnswer(gate.requestId, { allow: true }, { ...owner(), id: 99 });
    deliverGateAnswer(gate.requestId, { allow: false, text: 'no' }, window);
    expect((await (await call).json()).result.isError).toBe(true);
    expect(calls).toEqual([]);
  });

  it('takes the question back when goose gives up on the call', async () => {
    const window = owner();
    const relay = await openRelay('s1', siteUrl, window);
    const controller = new AbortController();
    const call = post(
      relay,
      { id: 4, method: 'tools/call', params: { name: 'hold', arguments: {} } },
      controller.signal
    ).catch(() => null);
    const gate = await nextGate(window);
    controller.abort();
    await call;
    for (let i = 0; i < 50; i++) {
      if (window.sent.some((s) => s.channel === 'site-relay:gate-withdraw')) break;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(window.sent).toContainEqual({
      channel: 'site-relay:gate-withdraw',
      payload: gate.requestId,
    });
    deliverGateAnswer(gate.requestId, { allow: true }, window);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(calls).toEqual([]);
  });
});

describe('getRelayToolInfo', () => {
  it('reports a tool the relay remembered from tools/list, by its goose name', async () => {
    const window = owner();
    const relay = await openRelay('s1', siteUrl, window);
    await (await post(relay, { id: 1, method: 'tools/list' })).text();
    const host = new URL(siteUrl).host;

    expect(getRelayToolInfo('s1', `site_${host.replace(/[.:]/g, '_')}__search`, window)).toEqual({
      description: 'Searches the site.',
      inputSchema: { type: 'object' },
      annotations: { readOnlyHint: true },
    });
    expect(getRelayToolInfo('s1', `site_${host.replace(/[.:]/g, '_')}__hold`, window)).toEqual({
      description: undefined,
      inputSchema: { type: 'object' },
      annotations: undefined,
    });
  });

  it('also takes the plain tool name, not just the prefixed goose one', async () => {
    const window = owner();
    const relay = await openRelay('s1', siteUrl, window);
    await (await post(relay, { id: 1, method: 'tools/list' })).text();

    expect(getRelayToolInfo('s1', 'search', window)).toEqual({
      description: 'Searches the site.',
      inputSchema: { type: 'object' },
      annotations: { readOnlyHint: true },
    });
  });

  it('is undefined for a tool the relay never listed', async () => {
    const window = owner();
    const relay = await openRelay('s1', siteUrl, window);
    await (await post(relay, { id: 1, method: 'tools/list' })).text();
    const host = new URL(siteUrl).host;

    expect(
      getRelayToolInfo('s1', `site_${host.replace(/[.:]/g, '_')}__missing`, window)
    ).toBeUndefined();
  });

  it('answers only the window the relay belongs to', async () => {
    const window = owner();
    const relay = await openRelay('s1', siteUrl, window);
    await (await post(relay, { id: 1, method: 'tools/list' })).text();
    const host = new URL(siteUrl).host;

    expect(
      getRelayToolInfo('s1', `site_${host.replace(/[.:]/g, '_')}__search`, {
        ...owner(),
        id: window.id + 1,
      })
    ).toBeUndefined();
  });

  it("answers main's tool-info request only for the window that asks", async () => {
    const handlers = new Map<
      string,
      (event: { sender: RelayOwner }, ...args: unknown[]) => unknown
    >();
    registerSiteRelay({
      handle: (channel, listener) => handlers.set(channel, listener),
      on: () => {},
    });
    const window = owner();
    const relay = await openRelay('s1', siteUrl, window);
    await (await post(relay, { id: 1, method: 'tools/list' })).text();
    const ask = handlers.get('site-relay:tool-info')!;

    expect(ask({ sender: window }, 's1', 'search')).toEqual({
      description: 'Searches the site.',
      inputSchema: { type: 'object' },
      annotations: { readOnlyHint: true },
    });
    expect(ask({ sender: { ...owner(), id: window.id + 1 } }, 's1', 'search')).toBeUndefined();
  });

  it('is undefined for a session with no relay open', () => {
    expect(getRelayToolInfo('no-such-session', 'site_x__y', owner())).toBeUndefined();
  });
});
