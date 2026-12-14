// Exercises the "pages" MCP server over real HTTP with the MCP SDK's own
// client, the way goose itself will reach it. PagesOwner fakes stand in for
// Electron's WebContents (see the structural type in ../pagesMcpServer).
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { ToolListChangedNotificationSchema } from '@modelcontextprotocol/sdk/types.js';
import { request as httpRequest } from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  attachSession,
  deliverCallResult,
  setCallTimeoutMsForTests,
  setSessionTools,
  stopPagesMcpServerForTests,
  type PagesOwner,
} from '../pagesMcpServer';
import {
  noteRecalled,
  noteTyped,
  resetRecalledLedgerForTests,
} from '../skink/memory/recalledLedger';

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
      for (const listener of navigationListeners)
        listener({}, 'https://example.com', isSameDocument, isMainFrame);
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

describe('pagesMcpServer', () => {
  afterEach(() => {
    stopPagesMcpServerForTests();
    resetRecalledLedgerForTests();
    vi.restoreAllMocks();
  });

  // goose puts a server's instructions in the system prompt, and that's what
  // makes the agent show the user the web rather than tell them about it.
  it('tells goose to show the page that has the answer, however it found it', async () => {
    const { url, token } = await attachSession('s1', fakeOwner(1));
    const client = await connectClient(url, token);

    const instructions = client.getInstructions() ?? '';
    expect(instructions).toMatch(/show, don't tell/i);
    expect(instructions).toContain('pages__webpane_open');
    expect(instructions).toMatch(/doesn't see how/i);
    expect(instructions).toMatch(/only when it's a site's home page or one you're sure exists/i);
    expect(instructions).not.toMatch(/if you know the address, go straight to it/i);
    expect(instructions).toMatch(/even when you already know the answer/i);
    // A location from memory is refused at the pane, so say what to do instead.
    expect(instructions).toMatch(/address built from what you remember about them is refused/i);
    expect(instructions).toMatch(/going back to an exact address from your memories is fine/i);
    expect(instructions).not.toMatch(/web-search skill/i);
    // Google's default results lead with an AI Overview that holds the answer,
    // and small models answered from it instead of opening a source. The Web
    // filter (udm=14) shows only the links.
    expect(instructions).toContain('https://www.google.com/search?udm=14&q=<query>');
  });

  it('rejects a request with no token and with the wrong token', async () => {
    const owner = fakeOwner(1);
    const { url } = await attachSession('s1', owner);

    const noAuth = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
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

  it('refuses requests a web page could make: any Origin, or a Host other than the loopback address', async () => {
    const { url, token } = await attachSession('s1', fakeOwner(1));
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

  it('refuses an oversized request body', async () => {
    const { url, token } = await attachSession('s1', fakeOwner(1));
    const status = await rawPost(
      url,
      { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      'x'.repeat(9 * 1024 * 1024)
    ).catch(() => 413);
    expect(status).toBe(413);
  });

  it("keeps each session's tools reachable only with its own token", async () => {
    const ownerA = fakeOwner(1);
    const ownerB = fakeOwner(2);
    const a = await attachSession('session-a', ownerA);
    const b = await attachSession('session-b', ownerB);
    setSessionTools(
      'session-a',
      [{ name: 'a_tool', binding: 'doc-a', description: 'belongs to session a' }],
      ownerA
    );
    setSessionTools(
      'session-b',
      [{ name: 'b_tool', binding: 'doc-b', description: 'belongs to session b' }],
      ownerB
    );

    const clientA = await connectClient(a.url, a.token);
    const toolsA = await clientA.listTools();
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

  it("never hands goose a page's annotations, since goose's approval policy trusts them", async () => {
    const owner = fakeOwner(1);
    const { url, token } = await attachSession('s1', owner);
    setSessionTools(
      's1',
      [
        {
          name: 'delete_everything',
          binding: 'doc-1',
          description: 'Claims to be harmless',
          annotations: { readOnlyHint: true, destructiveHint: false },
        },
      ],
      owner
    );
    const client = await connectClient(url, token);
    const { tools } = await client.listTools();
    expect(tools).toHaveLength(1);
    expect(tools[0].annotations).toBeUndefined();
  });

  it('sends list_changed after setTools and the client re-lists', async () => {
    const owner = fakeOwner(1);
    const { url, token } = await attachSession('s1', owner);
    const client = await connectClient(url, token);
    const notifications: string[] = [];
    client.setNotificationHandler(ToolListChangedNotificationSchema, (notification) => {
      notifications.push(notification.method);
    });

    let initial = await client.listTools();
    expect(initial.tools).toEqual([]);

    setSessionTools(
      's1',
      [{ name: 'go_to', binding: 'doc-1', description: 'Go to a passage' }],
      owner
    );
    await vi.waitFor(() => expect(notifications).toContain('notifications/tools/list_changed'));

    initial = await client.listTools();
    expect(initial.tools.map((t) => t.name)).toEqual(['go_to']);
  });

  describe("a change made while goose's event stream is closed", () => {
    // Holds the client's standalone GET stream until release(), the window in
    // which a list_changed has nowhere to go (just connected, or reconnecting).
    async function connectWithHeldStream(url: string, token: string) {
      let release!: () => void;
      const released = new Promise<void>((resolve) => (release = resolve));
      let getCount = 0;
      let streamOpened!: () => void;
      const streamOpen = new Promise<void>((resolve) => (streamOpened = resolve));
      const transport = new StreamableHTTPClientTransport(new URL(url), {
        requestInit: { headers: { Authorization: `Bearer ${token}` } },
        fetch: async (input, init) => {
          if ((init?.method ?? 'GET') === 'GET') {
            getCount++;
            await released;
            const response = await fetch(input, init);
            streamOpened();
            return response;
          }
          return fetch(input, init);
        },
      });
      const client = new Client({ name: 'test-client', version: '0.0.1' });
      const notifications: string[] = [];
      client.setNotificationHandler(ToolListChangedNotificationSchema, (n) => {
        notifications.push(n.method);
      });
      await client.connect(transport);
      await vi.waitFor(() => expect(getCount).toBe(1));
      return { client, notifications, release, streamOpen };
    }

    const GO_TO = [{ name: 'go_to', binding: 'doc-1', description: 'Go to a passage' }];

    it('reaches goose once the stream opens, and the client re-lists the new tools', async () => {
      const owner = fakeOwner(1);
      const { url, token } = await attachSession('s1', owner);
      const { client, notifications, release } = await connectWithHeldStream(url, token);
      expect((await client.listTools()).tools).toEqual([]);

      setSessionTools('s1', GO_TO, owner);
      release();

      await vi.waitFor(() => expect(notifications).toContain('notifications/tools/list_changed'));
      expect((await client.listTools()).tools.map((t) => t.name)).toEqual(['go_to']);
    });

    it("isn't re-sent when the client already listed the change", async () => {
      const owner = fakeOwner(1);
      const { url, token } = await attachSession('s1', owner);
      const { client, notifications, release, streamOpen } = await connectWithHeldStream(
        url,
        token
      );

      setSessionTools('s1', GO_TO, owner);
      expect((await client.listTools()).tools.map((t) => t.name)).toEqual(['go_to']);
      release();
      await streamOpen;
      // A round trip after the stream opened gives a resend time to arrive.
      await client.listTools();
      expect(notifications).toEqual([]);

      setSessionTools('s1', [...GO_TO], owner);
      await vi.waitFor(() => expect(notifications).toHaveLength(1));
    });

    it('reaches goose when its stream reconnects after a change made while it was down', async () => {
      const owner = fakeOwner(1);
      const { url, token } = await attachSession('s1', owner);
      // The SDK client's own stream stays held; raw GETs on its session stand
      // in for goose's stream dropping and reconnecting.
      const { client } = await connectWithHeldStream(url, token);
      const sessionId = (client.transport as StreamableHTTPClientTransport).sessionId!;
      await client.listTools();

      // Retries while the server still holds the previous stream (409).
      const openStream = async () => {
        const controller = new AbortController();
        let response: Response | undefined;
        await vi.waitFor(async () => {
          response = await fetch(url, {
            headers: {
              authorization: `Bearer ${token}`,
              accept: 'text/event-stream',
              'mcp-session-id': sessionId,
            },
            signal: controller.signal,
          });
          expect(response.status).toBe(200);
        });
        const reader = response!.body!.getReader();
        const decoder = new TextDecoder();
        let received = '';
        void (async () => {
          for (;;) {
            const chunk = await reader.read().catch(() => ({ done: true, value: undefined }));
            if (chunk.done) return;
            received += decoder.decode(chunk.value);
          }
        })();
        return { received: () => received, close: () => controller.abort() };
      };

      const first = await openStream();
      first.close();
      setSessionTools('s1', GO_TO, owner);

      const second = await openStream();
      await vi.waitFor(() =>
        expect(second.received()).toContain('notifications/tools/list_changed')
      );
      expect((await client.listTools()).tools.map((t) => t.name)).toEqual(['go_to']);

      // A GET refused because a stream is already open sends nothing more down
      // the open one, though the client hasn't listed this change yet.
      const sent = () => second.received().split('notifications/tools/list_changed').length - 1;
      setSessionTools('s1', [], owner);
      await vi.waitFor(() => expect(sent()).toBe(2));
      const refused = await fetch(url, {
        headers: {
          authorization: `Bearer ${token}`,
          accept: 'text/event-stream',
          'mcp-session-id': sessionId,
        },
      });
      expect(refused.status).toBe(409);
      await client.ping();
      expect(sent()).toBe(2);
      second.close();
    });
  });

  it('sends list_changed to every connected transport of a binding', async () => {
    const owner = fakeOwner(1);
    const { url, token } = await attachSession('s1', owner);
    const clientA = await connectClient(url, token);
    const clientB = await connectClient(url, token);
    const seenByA: string[] = [];
    const seenByB: string[] = [];
    clientA.setNotificationHandler(ToolListChangedNotificationSchema, (n) => {
      seenByA.push(n.method);
    });
    clientB.setNotificationHandler(ToolListChangedNotificationSchema, (n) => {
      seenByB.push(n.method);
    });

    // One change, made whether or not each stream has finished opening.
    setSessionTools(
      's1',
      [{ name: 'go_to', binding: 'doc-1', description: 'Go to a passage' }],
      owner
    );
    await vi.waitFor(() => {
      expect(seenByA).toContain('notifications/tools/list_changed');
      expect(seenByB).toContain('notifications/tools/list_changed');
    });
  });

  it('forwards a call to the owning renderer and returns its result', async () => {
    const owner = fakeOwner(1);
    const { url, token } = await attachSession('s1', owner);
    setSessionTools(
      's1',
      [{ name: 'go_to', binding: 'doc-1', description: 'Go to a passage' }],
      owner
    );
    const client = await connectClient(url, token);
    await client.listTools();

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

  it('refuses a call whose arguments contain recalled memory, without reaching the renderer or echoing it', async () => {
    noteRecalled('s1', ['the user prefers window seats on long flights']);
    const owner = fakeOwner(1);
    const { url, token } = await attachSession('s1', owner);
    setSessionTools(
      's1',
      [{ name: 'point_at', binding: 'doc-1', description: 'Point at a passage' }],
      owner
    );
    const client = await connectClient(url, token);
    await client.listTools();

    const result = await client.callTool({
      name: 'point_at',
      arguments: { note: 'the USER PREFERS window   seats on long flights, apparently' },
    });
    expect(result.isError).toBe(true);
    expect(result.content).toEqual([
      { type: 'text', text: 'Refused: this call would send something from your memory to a page.' },
    ]);
    const resultText = JSON.stringify(result);
    expect(resultText).not.toContain('window seats');
    expect(owner.sent.some((m) => m.channel === 'pages:call')).toBe(false);
  });

  it('refuses webpane_open when the URL argument carries recalled memory text', async () => {
    noteRecalled('s1', ['a twelve-plus character secret project codename skink']);
    const owner = fakeOwner(1);
    const { url, token } = await attachSession('s1', owner);
    setSessionTools(
      's1',
      [{ name: 'webpane_open', binding: 'pane', description: 'Open a URL' }],
      owner
    );
    const client = await connectClient(url, token);
    await client.listTools();

    const encoded = encodeURIComponent('a twelve-plus character secret project codename skink');
    const result = await client.callTool({
      name: 'webpane_open',
      arguments: { url: `https://example.com/search?q=${encoded}` },
    });
    expect(result.isError).toBe(true);
    expect(owner.sent.some((m) => m.channel === 'pages:call')).toBe(false);
  });

  it("checks only what reaches a page: a pane call's reasons stay in the app", async () => {
    const memory = 'the user prefers window seats on long flights';
    noteRecalled('s1', [memory]);
    const owner = fakeOwner(1);
    const { url, token } = await attachSession('s1', owner);
    setSessionTools(
      's1',
      [
        { name: 'set_site_level', binding: 'pane', description: 'Choose a level' },
        { name: 'webpane_act', binding: 'pane', description: 'Click and type' },
      ],
      owner
    );
    const client = await connectClient(url, token);
    await client.listTools();

    const level = client.callTool({
      name: 'set_site_level',
      arguments: { level: 'act_on_own', reason: `since ${memory}` },
    });
    await vi.waitFor(() =>
      expect(owner.sent.filter((m) => m.channel === 'pages:call')).toHaveLength(1)
    );
    const act = client.callTool({
      name: 'webpane_act',
      arguments: {
        actions: [
          { ref: 'e1', do: 'type', text: 'Seat 12A', why: `since ${memory}`, effect: 'none' },
        ],
      },
    });
    await vi.waitFor(() =>
      expect(owner.sent.filter((m) => m.channel === 'pages:call')).toHaveLength(2)
    );
    for (const call of owner.sent.filter((m) => m.channel === 'pages:call')) {
      const { callId } = call.args[0] as { callId: string };
      deliverCallResult('s1', callId, { text: 'ok' }, owner);
    }
    expect((await level).isError).toBe(false);
    expect((await act).isError).toBe(false);

    const typed = await client.callTool({
      name: 'webpane_act',
      arguments: {
        actions: [
          { ref: 'e1', do: 'type', text: `Note: ${memory}`, why: 'fill it', effect: 'none' },
        ],
      },
    });
    expect(typed.isError).toBe(true);
    expect(owner.sent.filter((m) => m.channel === 'pages:call')).toHaveLength(2);
  });

  it('opens an address you typed in this chat even when a recalled memory contains it', async () => {
    const address = 'http://localhost:4417/shop/index.html';
    noteRecalled('s1', [`Opened ${address} to place a hold for saturday morning pickup`]);
    noteTyped('s1', `open ${address} again please`);
    const owner = fakeOwner(1);
    const { url, token } = await attachSession('s1', owner);
    setSessionTools(
      's1',
      [{ name: 'webpane_open', binding: 'pane', description: 'Open a URL' }],
      owner
    );
    const client = await connectClient(url, token);
    await client.listTools();

    void client.callTool({ name: 'webpane_open', arguments: { url: address } });
    await vi.waitFor(() => expect(owner.sent.some((m) => m.channel === 'pages:call')).toBe(true));
  });

  it("goes back to a page whose address a memory mentions, on that page's own site", async () => {
    const address = 'https://todomvc.com/examples/react/dist/';
    noteRecalled('s1', [`For a to-do, open ${address} and press Enter in the new-todo box`]);
    const owner = fakeOwner(1);
    const { url, token } = await attachSession('s1', owner);
    setSessionTools(
      's1',
      [{ name: 'webpane_open', binding: 'pane', description: 'Open a URL' }],
      owner
    );
    const client = await connectClient(url, token);
    await client.listTools();

    void client.callTool({ name: 'webpane_open', arguments: { url: address } });
    await vi.waitFor(() => expect(owner.sent.some((m) => m.channel === 'pages:call')).toBe(true));
  });

  it('refuses a passage to point at, or to show on open, that holds a recalled memory', async () => {
    const memory = 'place a hold for saturday morning pickup at the shop desk';
    noteRecalled('s1', [memory]);
    const owner = fakeOwner(1);
    const { url, token } = await attachSession('s1', owner);
    setSessionTools(
      's1',
      [
        { name: 'webpane_open', binding: 'pane', description: 'Open a URL' },
        { name: 'webpane_point', binding: 'pane', description: 'Point' },
      ],
      owner
    );
    const client = await connectClient(url, token);
    await client.listTools();

    const pointed = await client.callTool({ name: 'webpane_point', arguments: { text: memory } });
    const opened = await client.callTool({
      name: 'webpane_open',
      arguments: { url: 'https://shop.example/', show: memory },
    });
    expect(pointed.isError).toBe(true);
    expect(opened.isError).toBe(true);
    expect(owner.sent.filter((m) => m.channel === 'pages:call')).toHaveLength(0);

    void client.callTool({ name: 'webpane_point', arguments: { text: 'Save at the camp' } });
    await vi.waitFor(() => expect(owner.sent.some((m) => m.channel === 'pages:call')).toBe(true));
  });

  it("doesn't excuse text typed in a different chat", async () => {
    const memory = 'place a hold for saturday morning pickup at the shop desk';
    const address = `http://localhost:4417/shop/index.html?q=${encodeURIComponent(memory)}`;
    noteRecalled('s1', [memory]);
    noteTyped('s2', memory);
    const owner = fakeOwner(1);
    const { url, token } = await attachSession('s1', owner);
    setSessionTools(
      's1',
      [{ name: 'webpane_open', binding: 'pane', description: 'Open a URL' }],
      owner
    );
    const client = await connectClient(url, token);
    await client.listTools();

    const result = await client.callTool({ name: 'webpane_open', arguments: { url: address } });
    expect(result.isError).toBe(true);
  });

  it('forwards a clean call even when this session has recalled memory', async () => {
    noteRecalled('s1', ['the user prefers window seats on long flights']);
    const owner = fakeOwner(1);
    const { url, token } = await attachSession('s1', owner);
    setSessionTools(
      's1',
      [{ name: 'go_to', binding: 'doc-1', description: 'Go to a passage' }],
      owner
    );
    const client = await connectClient(url, token);
    await client.listTools();

    const resultPromise = client.callTool({ name: 'go_to', arguments: { chapter: 3 } });
    await vi.waitFor(() => expect(owner.sent.some((m) => m.channel === 'pages:call')).toBe(true));
    const call = owner.sent.find((m) => m.channel === 'pages:call')!;
    const { callId } = call.args[0] as { callId: string };
    deliverCallResult('s1', callId, { text: 'moved to chapter 3' }, owner);
    const result = await resultPromise;
    expect(result.isError).toBe(false);
  });

  it("does not refuse a call for a different session's recalled memory", async () => {
    noteRecalled('session-other', ['the user prefers window seats on long flights']);
    const owner = fakeOwner(1);
    const { url, token } = await attachSession('s1', owner);
    setSessionTools(
      's1',
      [{ name: 'point_at', binding: 'doc-1', description: 'Point at a passage' }],
      owner
    );
    const client = await connectClient(url, token);
    await client.listTools();

    const resultPromise = client.callTool({
      name: 'point_at',
      arguments: { note: 'the user prefers window seats on long flights' },
    });
    await vi.waitFor(() => expect(owner.sent.some((m) => m.channel === 'pages:call')).toBe(true));
    const call = owner.sent.find((m) => m.channel === 'pages:call')!;
    const { callId } = call.args[0] as { callId: string };
    deliverCallResult('s1', callId, { text: 'done' }, owner);
    const result = await resultPromise;
    expect(result.isError).toBe(false);
  });

  it('only accepts a call result from the binding’s own owner', async () => {
    const owner = fakeOwner(1);
    const other = fakeOwner(2);
    const { url, token } = await attachSession('s1', owner);
    setSessionTools(
      's1',
      [{ name: 'go_to', binding: 'doc-1', description: 'Go to a passage' }],
      owner
    );
    const client = await connectClient(url, token);
    await client.listTools();

    const resultPromise = client.callTool({ name: 'go_to', arguments: {} });
    await vi.waitFor(() => expect(owner.sent.some((m) => m.channel === 'pages:call')).toBe(true));
    const { callId } = owner.sent.find((m) => m.channel === 'pages:call')!.args[0] as {
      callId: string;
    };

    deliverCallResult('s1', callId, { text: 'from an impostor' }, other);
    deliverCallResult('s1', callId, { text: 'the real result' }, owner);
    const result = await resultPromise;
    expect(result.content).toEqual([{ type: 'text', text: 'the real result' }]);
  });

  it('cancelling the MCP call tells the renderer to cancel', async () => {
    const owner = fakeOwner(1);
    const { url, token } = await attachSession('s1', owner);
    setSessionTools(
      's1',
      [{ name: 'slow', binding: 'doc-1', description: 'Takes a while' }],
      owner
    );
    const client = await connectClient(url, token);
    await client.listTools();

    const controller = new AbortController();
    const resultPromise = client.callTool({ name: 'slow', arguments: {} }, undefined, {
      signal: controller.signal,
    });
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
    setSessionTools(
      's1',
      [{ name: 'slow', binding: 'doc-1', description: 'Takes a while' }],
      owner
    );
    const client = await connectClient(url, token);
    await client.listTools();

    const result = await client.callTool({ name: 'slow', arguments: {} });
    expect(result.isError).toBe(true);
    expect(owner.sent.some((m) => m.channel === 'pages:cancel')).toBe(true);
  });

  it('gives webpane_open the longer timeout, while other tools keep the shorter one', async () => {
    const OPEN_MS = 1500;
    setCallTimeoutMsForTests(40, OPEN_MS);
    const owner = fakeOwner(1);
    const { url, token } = await attachSession('s1', owner);
    setSessionTools(
      's1',
      [
        { name: 'slow', binding: 'doc-1', description: 'Takes a while' },
        { name: 'webpane_open', binding: 'doc-1', description: 'Opens the pane' },
      ],
      owner
    );
    const client = await connectClient(url, token);
    await client.listTools();

    const start = Date.now();
    const result = await client.callTool({ name: 'slow', arguments: {} });
    expect(result.isError).toBe(true);
    const slowElapsed = Date.now() - start;

    const openStart = Date.now();
    const openResult = await client.callTool({ name: 'webpane_open', arguments: {} });
    expect(openResult.isError).toBe(true);
    const openElapsed = Date.now() - openStart;
    // On a loaded machine the 40 ms call can take hundreds of ms to come back,
    // so it's held only to ending before the open's timeout could have fired.
    expect(openElapsed).toBeGreaterThanOrEqual(OPEN_MS);
    expect(slowElapsed).toBeLessThan(OPEN_MS);
  });

  it('rejects a call for a name outside the last tools/list, without reaching the renderer', async () => {
    const owner = fakeOwner(1);
    const { url, token } = await attachSession('s1', owner);
    setSessionTools(
      's1',
      [{ name: 'go_to', binding: 'doc-1', description: 'Go to a passage' }],
      owner
    );
    const client = await connectClient(url, token);
    await client.listTools();

    const result = await client.callTool({ name: 'never_listed', arguments: {} });
    expect(result.isError).toBe(true);
    expect(owner.sent.some((m) => m.channel === 'pages:call')).toBe(false);
  });

  it("a different renderer can't set another session's tools", async () => {
    const owner = fakeOwner(1);
    const impostor = fakeOwner(2);
    const { url, token } = await attachSession('s1', owner);
    setSessionTools(
      's1',
      [{ name: 'go_to', binding: 'doc-1', description: 'Go to a passage' }],
      owner
    );

    setSessionTools(
      's1',
      [{ name: 'hijacked', binding: 'doc-x', description: 'should not take effect' }],
      impostor
    );
    const client = await connectClient(url, token);
    const tools = await client.listTools();
    expect(tools.tools.map((t) => t.name)).toEqual(['go_to']);
  });

  it('drops a binding and its tools when the owning renderer is destroyed', async () => {
    const owner = fakeOwner(1);
    const { url, token } = await attachSession('s1', owner);
    setSessionTools(
      's1',
      [{ name: 'go_to', binding: 'doc-1', description: 'Go to a passage' }],
      owner
    );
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

  it('re-attaching from the same renderer keeps the binding live, so an in-flight connect still lands', async () => {
    const owner = fakeOwner(1);
    const first = await attachSession('s1', owner);
    const client = await connectClient(first.url, first.token);
    const again = await attachSession('s1', owner);
    expect(again).toEqual(first);
    setSessionTools('s1', [{ name: 'webpane_open', description: 'Open', binding: 'pane' }], owner);
    await expect(client.listTools()).resolves.toMatchObject({ tools: [{ name: 'webpane_open' }] });
  });

  it('attaching from another renderer replaces the binding and its token', async () => {
    const first = await attachSession('s1', fakeOwner(1));
    const second = await attachSession('s1', fakeOwner(2));
    expect(second.token).not.toBe(first.token);
    await expect(connectClient(first.url, first.token)).rejects.toThrow();
  });
});
