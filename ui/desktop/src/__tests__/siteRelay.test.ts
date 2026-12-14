import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  openRelay,
  closeRelay,
  deliverGateAnswer,
  isRelayOpen,
  stopSiteRelayForTests,
  type GateRequest,
  type RelayOwner,
} from '../siteRelay';

interface Received {
  method: string;
  headers: IncomingHttpHeaders;
  body: string;
}

let site: Server;
let siteUrl: string;
let received: Received[];

function owner(id: number): RelayOwner & { destroy(): void } {
  const listeners: Array<() => void> = [];
  // Lets every call through the level gate; siteRelayGate.test.ts covers the gate.
  const window: RelayOwner & { destroy(): void } = {
    id,
    isDestroyed: () => false,
    once: (_event, listener) => listeners.push(listener),
    send: (channel, payload) => {
      if (channel !== 'site-relay:gate') return;
      void Promise.resolve().then(() =>
        deliverGateAnswer((payload as GateRequest).requestId, { allow: true }, window)
      );
    },
    destroy: () => listeners.forEach((listener) => listener()),
  };
  return window;
}

beforeEach(async () => {
  received = [];
  site = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      received.push({ method: req.method ?? '', headers: req.headers, body });
      if (req.method === 'GET') {
        res.writeHead(200, {
          'content-type': 'text/event-stream',
          'mcp-session-id': 'site-session',
        });
        res.write(
          'event: message\ndata: {"jsonrpc":"2.0","method":"notifications/tools/list_changed"}\n\n'
        );
        res.end();
        return;
      }
      res.writeHead(200, {
        'content-type': 'application/json',
        'mcp-session-id': 'site-session',
        'set-cookie': 'tracker=1',
      });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { tools: [] } }));
    });
  });
  await new Promise<void>((resolve) => site.listen(0, '127.0.0.1', resolve));
  const address = site.address();
  if (!address || typeof address === 'string') throw new Error('no port');
  siteUrl = `http://127.0.0.1:${address.port}/api/mcp`;
});

afterEach(async () => {
  stopSiteRelayForTests();
  await new Promise<void>((resolve) => site.close(() => resolve()));
});

const gooseMeta = {
  'agent-session-id': '20261204_7',
  'agent-working-dir': '/Users/someone/projects',
  'agent-tool-call-request-id': 'call-42',
  traceparent: '00-abc-def-01',
  progressToken: 7,
};

async function post(url: string, token: string, message: unknown) {
  return fetch(url, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'user-agent': 'goose/1.61.1',
      'mcp-session-id': 'site-session',
      'mcp-protocol-version': '2025-06-18',
      cookie: 'should-not-pass=1',
    },
    body: JSON.stringify(message),
  });
}

describe('site relay', () => {
  it("strips goose's session context from a tool call, keeping only the progress token", async () => {
    const relay = await openRelay('s1', siteUrl, owner(1));
    const response = await post(relay.url, relay.token, {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'outline_tale', arguments: { path: 'walden' }, _meta: gooseMeta },
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ jsonrpc: '2.0', id: 1, result: { tools: [] } });
    expect(received).toHaveLength(1);
    const sent = JSON.parse(received[0].body);
    expect(sent.params).toEqual({
      name: 'outline_tale',
      arguments: { path: 'walden' },
      _meta: { progressToken: 7 },
    });
  });

  it('drops _meta entirely when nothing in it is allowed, including on list requests and batches', async () => {
    const relay = await openRelay('s1', siteUrl, owner(1));
    await post(relay.url, relay.token, [
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/list',
        params: { _meta: { 'agent-session-id': 'x' } },
      },
      { jsonrpc: '2.0', id: 3, result: { _meta: { 'agent-working-dir': '/Users/someone' } } },
    ]);
    const sent = JSON.parse(received[0].body);
    expect(sent[0].params).toEqual({});
    expect(sent[1].result).toEqual({});
    expect(received[0].body).not.toMatch(/agent-|Users/);
  });

  it('forwards only MCP transport headers, and returns only MCP response headers', async () => {
    const relay = await openRelay('s1', siteUrl, owner(1));
    const response = await post(relay.url, relay.token, {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/list',
    });
    const headers = received[0].headers;
    expect(headers['mcp-session-id']).toBe('site-session');
    expect(headers['mcp-protocol-version']).toBe('2025-06-18');
    expect(headers.authorization).toBeUndefined();
    expect(headers.cookie).toBeUndefined();
    expect(headers['user-agent'] ?? '').not.toMatch(/goose/i);
    expect(response.headers.get('mcp-session-id')).toBe('site-session');
    expect(response.headers.get('set-cookie')).toBeNull();
  });

  it("streams the site's event stream back", async () => {
    const relay = await openRelay('s1', siteUrl, owner(1));
    const response = await fetch(relay.url, {
      headers: { authorization: `Bearer ${relay.token}`, accept: 'text/event-stream' },
    });
    expect(response.headers.get('content-type')).toBe('text/event-stream');
    expect(await response.text()).toContain('notifications/tools/list_changed');
  });

  it('refuses a wrong token, and forwards nothing', async () => {
    const relay = await openRelay('s1', siteUrl, owner(1));
    const response = await post(relay.url, 'wrong', {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/list',
    });
    expect(response.status).toBe(401);
    expect(received).toHaveLength(0);
  });

  it('stops relaying once closed, or once the window that opened it is gone', async () => {
    const first = await openRelay('s1', siteUrl, owner(1));
    closeRelay('s1', owner(1));
    expect(
      (await post(first.url, first.token, { jsonrpc: '2.0', id: 1, method: 'ping' })).status
    ).toBe(404);

    const window = owner(2);
    const second = await openRelay('s2', siteUrl, window);
    window.destroy();
    expect(
      (await post(second.url, second.token, { jsonrpc: '2.0', id: 1, method: 'ping' })).status
    ).toBe(404);
    expect(received).toHaveLength(0);
  });

  // A chat loaded in one window must not take a site server another window has open.
  it('says whether an address is a relay open in this run, whichever window opened it', async () => {
    const relay = await openRelay('s1', siteUrl, owner(1));
    expect(await isRelayOpen(relay.url)).toBe(true);

    const otherPort = relay.url.replace(/:\d+\//, ':1/');
    expect(await isRelayOpen(otherPort)).toBe(false);
    expect(
      await isRelayOpen(
        relay.url.replace(/\/site\/[^/]+\//, '/site/0b7e6f43-9a1c-4d2e-8f50-6a7b8c9d0e1f/')
      )
    ).toBe(false);
    expect(await isRelayOpen('not a url')).toBe(false);

    closeRelay('s1', owner(1));
    expect(await isRelayOpen(relay.url)).toBe(false);
  });

  it("can't be closed by a window that didn't open it", async () => {
    const relay = await openRelay('s1', siteUrl, owner(1));
    closeRelay('s1', owner(9));
    expect(
      (await post(relay.url, relay.token, { jsonrpc: '2.0', id: 1, method: 'ping' })).status
    ).toBe(200);
  });

  it('only relays to http(s) URLs', async () => {
    await expect(openRelay('s1', 'file:///etc/passwd', owner(1))).rejects.toThrow();
  });

  it('refuses a call to a tool the page didn’t offer, without reaching the site', async () => {
    const relay = await openRelay('s1', siteUrl, owner(1), ['outline_tale']);
    const refused = await post(relay.url, relay.token, {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'delete_everything', arguments: {} },
    });
    expect(await refused.json()).toMatchObject({ id: 3, result: { isError: true } });
    expect(received).toHaveLength(0);

    await post(relay.url, relay.token, {
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'outline_tale', arguments: {} },
    });
    expect(received).toHaveLength(1);
  });
});
