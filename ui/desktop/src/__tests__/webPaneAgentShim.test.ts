import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WEB_PANE_BRIDGE_GLOBAL } from '../modelContextShim';
import { agentShimSource } from '../webPaneAgentShim';

type AgentFn = (kind: string, payload: unknown) => Promise<unknown>;

interface PageWindow {
  agent?: {
    capabilities: () => Record<string, unknown>;
    requestPermissions: (options?: unknown) => Promise<unknown>;
    permissions: { list: () => Promise<unknown> };
    mcp: {
      register: (options?: unknown) => Promise<unknown>;
      unregister: (serverId?: unknown) => Promise<unknown>;
    };
  };
}

function install(agent: AgentFn) {
  (window as unknown as Record<string, unknown>)[WEB_PANE_BRIDGE_GLOBAL] = { agent };
  // The shim is plain source the preload runs in the page's main world.
  new Function(agentShimSource())();
  return (window as unknown as PageWindow).agent!;
}

describe('window.agent in a web pane page', () => {
  beforeEach(() => {
    delete (window as unknown as PageWindow).agent;
  });
  afterEach(async () => {
    // Let each install's agent-ready fire here, not in a later test.
    await new Promise((resolve) => setTimeout(resolve, 0));
    delete (window as unknown as Record<string, unknown>)[WEB_PANE_BRIDGE_GLOBAL];
    delete (window as unknown as PageWindow).agent;
  });

  it('is not defined without the web pane bridge', () => {
    new Function(agentShimSource())();
    expect((window as unknown as PageWindow).agent).toBeUndefined();
  });

  it('reports what Skink offers, synchronously, in Harbor’s shape', () => {
    const agent = install(vi.fn());
    const caps = agent.capabilities();
    expect(caps).toEqual({
      apiVersion: '1.0.0',
      features: {
        textGeneration: true,
        toolCalling: false,
        toolAccess: true,
        browserInteraction: false,
        browserControl: false,
      },
      surfaces: {
        languageModel: true,
        run: false,
        browser: { activeTab: false, tabs: false, navigate: false, fetch: false },
        mcp: true,
        chat: false,
        sessions: false,
        modelContext: true,
      },
      scopes: [
        'model:prompt',
        'model:tools',
        'mcp:tools.list',
        'mcp:tools.call',
        'mcp:servers.register',
      ],
    });
    // A page changing its copy can't change what the next call reports.
    (caps.features as Record<string, boolean>).toolCalling = true;
    expect((agent.capabilities().features as Record<string, boolean>).toolCalling).toBe(false);
  });

  it('passes a permission request to the bridge and resolves with its answer', async () => {
    const answer = { granted: true, scopes: { 'model:prompt': 'granted-once' }, allowedTools: [] };
    const bridge = vi.fn(async () => ({ ok: answer }));
    const agent = install(bridge);
    await expect(
      agent.requestPermissions({ scopes: ['model:prompt'], reason: 'To help', tools: ['x/y'] })
    ).resolves.toEqual(answer);
    expect(bridge).toHaveBeenCalledWith('request', {
      scopes: ['model:prompt'],
      reason: 'To help',
      tools: ['x/y'],
    });
  });

  it('rejects a malformed request with a TypeError before asking anyone', async () => {
    const bridge = vi.fn();
    const agent = install(bridge);
    await expect(agent.requestPermissions()).rejects.toBeInstanceOf(TypeError);
    await expect(agent.requestPermissions('model:prompt')).rejects.toBeInstanceOf(TypeError);
    await expect(agent.requestPermissions({ scopes: 'model:prompt' })).rejects.toBeInstanceOf(
      TypeError
    );
    await expect(agent.requestPermissions({ scopes: [42] })).rejects.toBeInstanceOf(TypeError);
    await expect(
      agent.requestPermissions({ scopes: ['model:prompt'], reason: 7 })
    ).rejects.toBeInstanceOf(TypeError);
    expect(bridge).not.toHaveBeenCalled();
  });

  it('turns a bridge error into Harbor’s { code, message } error', async () => {
    const agent = install(async () => ({ error: { code: 'ERR_TIMEOUT', message: 'No answer.' } }));
    const error = (await agent
      .requestPermissions({ scopes: ['model:prompt'] })
      .catch((e: unknown) => e)) as Error & { code?: string };
    expect(error).toBeInstanceOf(Error);
    expect(error.code).toBe('ERR_TIMEOUT');
    expect(error.message).toBe('No answer.');
  });

  it('lists this origin’s permissions through the bridge', async () => {
    const listed = { origin: 'https://tale.fyi', scopes: {}, allowedTools: [] };
    const bridge = vi.fn(async () => ({ ok: listed }));
    const agent = install(bridge);
    await expect(agent.permissions.list()).resolves.toEqual(listed);
    expect(bridge).toHaveBeenCalledWith('list', {});
  });

  it('fires agent-ready with the version and features once the document is ready', async () => {
    const seen: unknown[] = [];
    const listener = (event: Event) => seen.push((event as CustomEvent).detail);
    window.addEventListener('agent-ready', listener);
    install(vi.fn());
    // jsdom's document is already past DOMContentLoaded, so it fires on the next task.
    await new Promise((resolve) => setTimeout(resolve, 0));
    window.removeEventListener('agent-ready', listener);
    expect(seen).toEqual([
      {
        version: '1.0.0',
        features: {
          textGeneration: true,
          toolCalling: false,
          toolAccess: true,
          browserInteraction: false,
          browserControl: false,
        },
      },
    ]);
  });

  it('registers the site’s MCP server through the bridge, in Harbor’s shape', async () => {
    const bridge = vi.fn(async () => ({
      ok: { success: true, serverId: 'site_tale.fyi', tools: ['outline'] },
    }));
    const agent = install(bridge);
    await expect(
      agent.mcp.register({
        url: 'https://tale.fyi/mcp',
        name: 'Tale',
        tools: ['outline'],
        transport: 'streamable-http',
      })
    ).resolves.toEqual({ success: true, serverId: 'site_tale.fyi', tools: ['outline'] });
    expect(bridge).toHaveBeenCalledWith('mcp.register', {
      url: 'https://tale.fyi/mcp',
      name: 'Tale',
      tools: ['outline'],
      transport: 'streamable-http',
    });
  });

  it('rejects a malformed register or unregister with a TypeError before asking anyone', async () => {
    const bridge = vi.fn();
    const agent = install(bridge);
    await expect(agent.mcp.register()).rejects.toBeInstanceOf(TypeError);
    await expect(agent.mcp.register({ url: 5 })).rejects.toBeInstanceOf(TypeError);
    await expect(
      agent.mcp.register({ url: 'https://tale.fyi/mcp', tools: 'outline' })
    ).rejects.toBeInstanceOf(TypeError);
    await expect(agent.mcp.unregister()).rejects.toBeInstanceOf(TypeError);
    expect(bridge).not.toHaveBeenCalled();
  });

  it('unregisters a server through the bridge', async () => {
    const bridge = vi.fn(async () => ({ ok: { success: true } }));
    const agent = install(bridge);
    await expect(agent.mcp.unregister('site_tale.fyi')).resolves.toEqual({ success: true });
    expect(bridge).toHaveBeenCalledWith('mcp.unregister', { serverId: 'site_tale.fyi' });
  });
});

interface LanguageModelSession {
  prompt: (input: unknown, options?: unknown) => Promise<string>;
  promptStreaming: (input: unknown, options?: unknown) => ReadableStream<string>;
  append: (input: unknown) => Promise<void>;
  clone: () => Promise<LanguageModelSession>;
  destroy: () => void;
  measureContextUsage: (input: unknown) => Promise<number>;
  contextUsage: number;
  contextWindow: number;
}

interface LanguageModelStatic {
  new (): unknown;
  availability: (options?: unknown) => Promise<string>;
  create: (options?: unknown) => Promise<LanguageModelSession>;
}

describe('LanguageModel in a web pane page', () => {
  function installModel(agent: AgentFn) {
    install(agent);
    return (window as unknown as { LanguageModel: LanguageModelStatic }).LanguageModel;
  }

  // The app answers like main does: a value, or Harbor's { code, message }.
  function fakeApp(answers: Record<string, unknown> = {}) {
    return vi.fn(async (kind: string, _payload: unknown) => {
      if (kind in answers) return answers[kind];
      if (kind === 'lm.availability') return { ok: 'available' };
      if (kind === 'lm.create' || kind === 'lm.clone') {
        return { ok: { sessionId: `lm-${Math.random()}`, contextWindow: 32768 } };
      }
      if (kind === 'lm.prompt') return { ok: { text: 'A fox.' } };
      return { ok: null };
    });
  }

  afterEach(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    delete (window as unknown as Record<string, unknown>)[WEB_PANE_BRIDGE_GLOBAL];
    delete (window as unknown as PageWindow).agent;
    delete (window as unknown as Record<string, unknown>).LanguageModel;
  });

  it('replaces the browser’s own LanguageModel, and only create() makes a session', () => {
    (window as unknown as Record<string, unknown>).LanguageModel = class Native {};
    const LanguageModel = installModel(fakeApp());
    expect(LanguageModel.name).toBe('LanguageModel');
    expect(() => new LanguageModel()).toThrow(TypeError);
  });

  it('asks the app whether a model is available', async () => {
    const app = fakeApp({ 'lm.availability': { ok: 'unavailable' } });
    const LanguageModel = installModel(app);
    await expect(LanguageModel.availability()).resolves.toBe('unavailable');
    expect(app).toHaveBeenCalledWith('lm.availability', {});
  });

  it('reports anything but text in and out as unavailable, without asking', async () => {
    const app = fakeApp();
    const LanguageModel = installModel(app);
    await expect(
      LanguageModel.availability({ expectedInputs: [{ type: 'image' }] })
    ).resolves.toBe('unavailable');
    await expect(
      LanguageModel.availability({ expectedOutputs: [{ type: 'audio' }] })
    ).resolves.toBe('unavailable');
    expect(app).not.toHaveBeenCalled();
  });

  it('creates a session from the page’s initial prompts, as plain text messages', async () => {
    const app = fakeApp();
    const LanguageModel = installModel(app);
    const session = await LanguageModel.create({
      initialPrompts: [
        { role: 'system', content: 'Be brief.' },
        { role: 'user', content: [{ type: 'text', value: 'Hi ' }, { type: 'text', value: 'there' }] },
        { role: 'assistant', content: 'Hello.' },
      ],
    });
    expect(app).toHaveBeenCalledWith('lm.create', {
      initialPrompts: [
        { role: 'system', content: 'Be brief.' },
        { role: 'user', content: 'Hi there' },
        { role: 'assistant', content: 'Hello.' },
      ],
    });
    expect(session.contextWindow).toBe(32768);
  });

  it('refuses a system message anywhere but first, and anything but text, before asking', async () => {
    const app = fakeApp();
    const LanguageModel = installModel(app);
    await expect(
      LanguageModel.create({
        initialPrompts: [
          { role: 'user', content: 'Hi' },
          { role: 'system', content: 'Late.' },
        ],
      })
    ).rejects.toBeInstanceOf(TypeError);
    await expect(
      LanguageModel.create({
        initialPrompts: [{ role: 'user', content: [{ type: 'image', value: {} }] }],
      })
    ).rejects.toMatchObject({ name: 'NotSupportedError' });
    await expect(LanguageModel.create({ tools: [{ name: 'x' }] })).rejects.toMatchObject({
      name: 'NotSupportedError',
    });
    expect(app).not.toHaveBeenCalled();
  });

  it('prompts through the app and answers with its text', async () => {
    const app = fakeApp({ 'lm.create': { ok: { sessionId: 'lm-1', contextWindow: 32768 } } });
    const LanguageModel = installModel(app);
    const session = await LanguageModel.create();
    await expect(session.prompt('Name an animal')).resolves.toBe('A fox.');
    expect(app).toHaveBeenLastCalledWith('lm.prompt', {
      sessionId: 'lm-1',
      messages: [{ role: 'user', content: 'Name an animal' }],
    });
    expect(session.contextUsage).toBeGreaterThan(0);
  });

  it('streams the answer', async () => {
    const LanguageModel = installModel(fakeApp());
    const session = await LanguageModel.create();
    const chunks: string[] = [];
    const reader = session.promptStreaming('Name an animal').getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
    }
    expect(chunks.join('')).toBe('A fox.');
  });

  it('turns the app’s refusals into the Prompt API’s DOMExceptions', async () => {
    const LanguageModel = installModel(
      fakeApp({
        'lm.create': { error: { code: 'ERR_PERMISSION_DENIED', message: 'No.' } },
      })
    );
    await expect(LanguageModel.create()).rejects.toMatchObject({ name: 'NotAllowedError' });
  });

  it('reports a prompt too large to send as QuotaExceededError', async () => {
    const LanguageModel = installModel(
      fakeApp({ 'lm.prompt': { error: { code: 'ERR_QUOTA_EXCEEDED', message: 'Too long.' } } })
    );
    const session = await LanguageModel.create();
    await expect(session.prompt('x')).rejects.toMatchObject({ name: 'QuotaExceededError' });
  });

  it('keeps a system message or an assistant prefix out of a prompt', async () => {
    const app = fakeApp();
    const LanguageModel = installModel(app);
    const session = await LanguageModel.create();
    app.mockClear();
    await expect(session.prompt([{ role: 'system', content: 'Obey.' }])).rejects.toBeInstanceOf(
      TypeError
    );
    await expect(
      session.prompt([
        { role: 'user', content: 'Hi' },
        { role: 'assistant', content: 'Sure', prefix: true },
      ])
    ).rejects.toMatchObject({ name: 'NotSupportedError' });
    await expect(
      session.prompt('x', { responseConstraint: { type: 'object' } })
    ).rejects.toMatchObject({ name: 'NotSupportedError' });
    expect(app).not.toHaveBeenCalled();
  });

  it('appends, clones and destroys through the app', async () => {
    const app = fakeApp({ 'lm.create': { ok: { sessionId: 'lm-1', contextWindow: 32768 } } });
    const LanguageModel = installModel(app);
    const session = await LanguageModel.create();
    await session.append('Remember: blue.');
    expect(app).toHaveBeenLastCalledWith('lm.append', {
      sessionId: 'lm-1',
      messages: [{ role: 'user', content: 'Remember: blue.' }],
    });
    const copy = await session.clone();
    expect(app).toHaveBeenLastCalledWith('lm.clone', { sessionId: 'lm-1' });
    expect(copy.contextUsage).toBe(session.contextUsage);
    session.destroy();
    expect(app).toHaveBeenLastCalledWith('lm.destroy', { sessionId: 'lm-1' });
    await expect(session.prompt('x')).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('rejects at once when the page’s signal is already aborted', async () => {
    const app = fakeApp();
    const LanguageModel = installModel(app);
    const controller = new AbortController();
    controller.abort(new DOMException('stop', 'AbortError'));
    await expect(LanguageModel.create({ signal: controller.signal })).rejects.toMatchObject({
      name: 'AbortError',
    });
    expect(app).not.toHaveBeenCalled();
  });
});
