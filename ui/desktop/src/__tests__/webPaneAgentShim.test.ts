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
        textGeneration: false,
        toolCalling: false,
        toolAccess: true,
        browserInteraction: false,
        browserControl: false,
      },
      surfaces: {
        languageModel: false,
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
    (caps.features as Record<string, boolean>).textGeneration = true;
    expect((agent.capabilities().features as Record<string, boolean>).textGeneration).toBe(false);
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
          textGeneration: false,
          toolCalling: false,
          toolAccess: false,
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
