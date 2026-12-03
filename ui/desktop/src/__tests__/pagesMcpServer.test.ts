// Exercises the "pages" MCP server over real HTTP with the MCP SDK's own
// client, the way goose itself will reach it. PagesOwner fakes stand in for
// Electron's WebContents (see the structural type in ../pagesMcpServer).
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {
  ListToolsResultSchema,
  ToolListChangedNotificationSchema,
} from '@modelcontextprotocol/sdk/types.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  attachSession,
  deliverCallResult,
  detachSession,
  setCallTimeoutMsForTests,
  setSessionTools,
  stopPagesMcpServerForTests,
  type PagesOwner,
} from '../pagesMcpServer';

function fakeOwner(id: number): PagesOwner & {
  sent: Array<{ channel: string; args: unknown[] }>;
  destroyedListeners: Array<() => void>;
  navigationListeners: Array<
    (event: unknown, url: string, isSameDocument: boolean, isMainFrame: boolean) => void
  >;
  destroy: () => void;
  navigate: (isMainFrame?: boolean, isSameDocument?: boolean) => void;
} {
  let destroyed = false;
  const sent: Array<{ channel: string; args: unknown[] }> = [];
  const destroyedListeners: Array<() => void> = [];
  const navigationListeners: Array<
    (event: unknown, url: string, isSameDocument: boolean, isMainFrame: boolean) => void
  > = [];
  return {
    id,
    isDestroyed: () => destroyed,
    send: (channel, ...args) => sent.push({ channel, args }),
    once: (event, listener) => {
      if (event === 'destroyed') destroyedListeners.push(listener);
    },
    on: (event, listener) => {
      if (event === 'did-start-navigation') navigationListeners.push(listener);
    },
    sent,
    destroyedListeners,
    navigationListeners,
    destroy: () => {
      destroyed = true;
      for (const listener of destroyedListeners) listener();
    },
    navigate: (isMainFrame = true, isSameDocument = false) => {
      for (const listener of navigationListeners) listener({}, 'https://example.com', isSameDocument, isMainFrame);
    },
  };
}

async function connectClient(url: string, token: string): Promise<Client> {
  const transport = new StreamableHTTPClientTransport(new URL(url), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  const client = new Client({ name: 'test-client', version: '0.0.1' });
  await client.connect(transport);
  return client;
}

describe('pagesMcpServer', () => {
  afterEach(() => {
    stopPagesMcpServerForTests();
    vi.restoreAllMocks();
  });

  it('rejects a request with no token and with the wrong token', async () => {
    const owner = fakeOwner(1);
    const { url } = await attachSession('s1', owner);

    const noAuth = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
    });
    expect(noAuth.status).toBe(401);

    const wrongAuth = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        authorization: 'Bearer not-the-token',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
    });
    expect(wrongAuth.status).toBe(401);
  });

  it("keeps each session's tools reachable only with its own token", async () => {
    const ownerA = fakeOwner(1);
    const ownerB = fakeOwner(2);
    const a = await attachSession('session-a', ownerA);
    const b = await attachSession('session-b', ownerB);
    setSessionTools('session-a', [{ name: 'a_tool', description: 'belongs to session a' }]);
    setSessionTools('session-b', [{ name: 'b_tool', description: 'belongs to session b' }]);

    const clientA = await connectClient(a.url, a.token);
    const toolsA = await clientA.listTools(undefined, ListToolsResultSchema);
    expect(toolsA.tools.map((t) => t.name)).toEqual(['a_tool']);

    // session a's token against session b's URL: wrong binding, 401.
    await expect(connectClient(b.url, a.token)).rejects.toBeDefined();

    const callWithWrongToken = await fetch(b.url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        authorization: `Bearer ${a.token}`,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 9,
        method: 'tools/call',
        params: { name: 'b_tool', arguments: {} },
      }),
    });
    expect(callWithWrongToken.status).toBe(401);
  });

  it('sends list_changed after setTools and the client re-lists', async () => {
    const owner = fakeOwner(1);
    const { url, token } = await attachSession('s1', owner);
    const client = await connectClient(url, token);
    const notifications: string[] = [];
    client.setNotificationHandler(ToolListChangedNotificationSchema, (notification) => {
      notifications.push(notification.method);
    });

    let initial = await client.listTools(undefined, ListToolsResultSchema);
    expect(initial.tools).toEqual([]);

    setSessionTools('s1', [{ name: 'go_to', description: 'Go to a passage' }]);
    await vi.waitFor(() => expect(notifications).toContain('notifications/tools/list_changed'));

    initial = await client.listTools(undefined, ListToolsResultSchema);
    expect(initial.tools.map((t) => t.name)).toEqual(['go_to']);
  });

  it('forwards a call to the owning renderer and returns its result', async () => {
    const owner = fakeOwner(1);
    const { url, token } = await attachSession('s1', owner);
    setSessionTools('s1', [{ name: 'go_to', description: 'Go to a passage' }]);
    const client = await connectClient(url, token);

    const resultPromise = client.callTool({ name: 'go_to', arguments: { chapter: 3 } });
    await vi.waitFor(() => expect(owner.sent.some((m) => m.channel === 'pages:call')).toBe(true));
    const call = owner.sent.find((m) => m.channel === 'pages:call')!;
    const { callId, name, args } = call.args[0] as { callId: string; name: string; args: unknown };
    expect(name).toBe('go_to');
    expect(args).toEqual({ chapter: 3 });

    deliverCallResult('s1', callId, { text: 'moved to chapter 3' }, owner);
    const result = await resultPromise;
    expect(result.content).toEqual([{ type: 'text', text: 'moved to chapter 3' }]);
    expect(result.isError).toBe(false);
  });

  it('only accepts a call result from the binding’s own owner', async () => {
    const owner = fakeOwner(1);
    const other = fakeOwner(2);
    const { url, token } = await attachSession('s1', owner);
    setSessionTools('s1', [{ name: 'go_to', description: 'Go to a passage' }]);
    const client = await connectClient(url, token);

    const resultPromise = client.callTool({ name: 'go_to', arguments: {} });
    await vi.waitFor(() => expect(owner.sent.some((m) => m.channel === 'pages:call')).toBe(true));
    const { callId } = owner.sent.find((m) => m.channel === 'pages:call')!.args[0] as { callId: string };

    deliverCallResult('s1', callId, { text: 'from an impostor' }, other);
    deliverCallResult('s1', callId, { text: 'the real result' }, owner);
    const result = await resultPromise;
    expect(result.content).toEqual([{ type: 'text', text: 'the real result' }]);
  });

  it('cancelling the MCP call tells the renderer to cancel', async () => {
    const owner = fakeOwner(1);
    const { url, token } = await attachSession('s1', owner);
    setSessionTools('s1', [{ name: 'slow', description: 'Takes a while' }]);
    const client = await connectClient(url, token);

    const controller = new AbortController();
    const resultPromise = client.callTool(
      { name: 'slow', arguments: {} },
      undefined,
      { signal: controller.signal }
    );
    resultPromise.catch(() => {});
    await vi.waitFor(() => expect(owner.sent.some((m) => m.channel === 'pages:call')).toBe(true));
    controller.abort();

    await vi.waitFor(() => expect(owner.sent.some((m) => m.channel === 'pages:cancel')).toBe(true));
    await expect(resultPromise).rejects.toBeDefined();
  });

  it('times out a call that never answers and tells the renderer to cancel', async () => {
    setCallTimeoutMsForTests(50);
    const owner = fakeOwner(1);
    const { url, token } = await attachSession('s1', owner);
    setSessionTools('s1', [{ name: 'slow', description: 'Takes a while' }]);
    const client = await connectClient(url, token);

    const result = await client.callTool({ name: 'slow', arguments: {} });
    expect(result.isError).toBe(true);
    expect(owner.sent.some((m) => m.channel === 'pages:cancel')).toBe(true);
  });

  it('drops a binding and its tools when the owning renderer is destroyed', async () => {
    const owner = fakeOwner(1);
    const { url, token } = await attachSession('s1', owner);
    setSessionTools('s1', [{ name: 'go_to', description: 'Go to a passage' }]);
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
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
      })
    ).resolves.toMatchObject({ status: 404 });
  });

  it('drops bindings on a full-page navigation but not an in-page one', async () => {
    const owner = fakeOwner(1);
    const { url, token } = await attachSession('s1', owner);

    owner.navigate(true, true);
    expect(
      (
        await fetch(url, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            accept: 'application/json, text/event-stream',
            authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
        })
      ).status
    ).not.toBe(404);

    owner.navigate(true, false);
    expect(
      (
        await fetch(url, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            accept: 'application/json, text/event-stream',
            authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
        })
      ).status
    ).toBe(404);
  });

  it('detachSession drops the binding', async () => {
    const owner = fakeOwner(1);
    const { url, token } = await attachSession('s1', owner);
    detachSession('s1');
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
    });
    expect(response.status).toBe(404);
  });
});
