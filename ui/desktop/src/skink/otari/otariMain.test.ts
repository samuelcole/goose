// A fake Otari over real HTTP: the OAuth loopback listener, PKCE, model
// listing and the tool-calling probe are exercised the way the main process
// runs them, with only the browser replaced by direct requests.
import { createHash } from 'node:crypto';
import { createServer, request as httpRequest, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  detectOtari,
  listOtariModels,
  OTARI_IPC,
  otariSignIn,
  probeOtariToolCalling,
  registerOtariIpc,
  runOtariOAuth,
} from './otariMain';
import { otariEndpoints } from './otariAddress';
import type { OtariKeyRecord } from './otariKeys';

type Reply = { status: number; json?: unknown };
type Handler = (req: IncomingMessage, body: string) => Reply | Promise<Reply>;

let server: Server;
let origin: string;
let handler: Handler;
const seen: { method: string; url: string; auth?: string; body: string }[] = [];

beforeEach(async () => {
  seen.length = 0;
  handler = () => ({ status: 404 });
  server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', async () => {
      seen.push({
        method: req.method ?? '',
        url: req.url ?? '',
        auth: req.headers.authorization,
        body,
      });
      const { status, json } = await handler(req, body);
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(json === undefined ? '' : JSON.stringify(json));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

function get(url: string, host?: string): Promise<{ status: number; body: string }> {
  const target = new URL(url);
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        host: '127.0.0.1',
        port: target.port,
        path: target.pathname + target.search,
        headers: { host: host ?? target.host },
      },
      (res) => {
        let body = '';
        res.on('data', (chunk) => (body += chunk));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
      }
    );
    req.on('error', reject);
    req.end();
  });
}

const LOOPBACK = new Set(['localhost', '127.0.0.1']);

/**
 * Otari's app sign-in as documented (docs.otari.ai, "OAuth apps"): the
 * authorize endpoint validates its parameters, then accepts a registered
 * client ID or, with open apps on, a client ID equal to the callback's
 * origin. otari.ai answers 400 for anything else.
 */
function fakeOtari({
  registered = [] as string[],
  open = false,
  accessToken = 'otari-key-1',
  manageUrl = undefined as string | undefined,
  revokeStatus = 200,
} = {}) {
  let challenge = '';
  let token = accessToken;
  const revoked: string[] = [];
  const known = (clientId: string, redirectUri: string) => {
    let redirect: URL;
    try {
      redirect = new URL(redirectUri);
    } catch {
      return false;
    }
    if (redirect.protocol !== 'http:' || !LOOPBACK.has(redirect.hostname)) return false;
    return registered.includes(clientId) || (open && clientId === redirect.origin);
  };
  handler = (req, body) => {
    const url = new URL(req.url ?? '/', 'http://otari.test');
    if (url.pathname === '/api/v1/oauth/apps/authorize') {
      const p = url.searchParams;
      if (
        !/^[A-Za-z0-9._~+/=-]{16,256}$/.test(p.get('state') ?? '') ||
        !/^[A-Za-z0-9_-]{43}$/.test(p.get('code_challenge') ?? '') ||
        p.get('code_challenge_method') !== 'S256' ||
        !p.get('client_id') ||
        !p.get('redirect_uri')
      ) {
        return { status: 400, json: { error: 'invalid_request' } };
      }
      return known(p.get('client_id')!, p.get('redirect_uri')!)
        ? { status: 302 }
        : { status: 400, json: { error: 'invalid_request' } };
    }
    if (url.pathname === '/api/v1/oauth/apps/revoke') {
      const form = new URLSearchParams(body);
      if (revokeStatus === 200) revoked.push(form.get('token') ?? '');
      return { status: revokeStatus };
    }
    if (url.pathname !== '/api/v1/oauth/apps/token') return { status: 404 };
    const form = new URLSearchParams(body);
    const computed = createHash('sha256')
      .update(form.get('code_verifier') ?? '')
      .digest('base64url');
    if (
      form.get('grant_type') !== 'authorization_code' ||
      form.get('code') !== 'the-code' ||
      !known(form.get('client_id') ?? '', form.get('redirect_uri') ?? '') ||
      computed !== challenge
    ) {
      return { status: 400, json: { error: 'invalid_grant' } };
    }
    return {
      status: 200,
      json: { access_token: token, token_type: 'bearer', manage_url: manageUrl },
    };
  };
  return {
    setChallenge: (value: string) => (challenge = value),
    setToken: (value: string) => (token = value),
    revoked,
  };
}

describe('detectOtari', () => {
  it('finds the /api/v1 prefix when the server answers there, even without a key', async () => {
    handler = (req) => (req.url === '/api/v1/models' ? { status: 401 } : { status: 404 });
    expect(await detectOtari(origin, null)).toEqual({ status: 'found', prefix: '/api/v1' });
  });

  it('falls back to /v1 behind a rewriting proxy', async () => {
    handler = (req) => (req.url === '/v1/models' ? { status: 401 } : { status: 404 });
    expect(await detectOtari(origin, null)).toEqual({ status: 'found', prefix: '/v1' });
  });

  it('checks only the prefix the user typed', async () => {
    handler = (req) =>
      req.url === '/api/v1/models' ? { status: 200, json: { data: [] } } : { status: 404 };
    expect(await detectOtari(origin, '/v1')).toEqual({ status: 'not-otari' });
  });

  it('reports a server that is not running', async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    expect(await detectOtari(origin, null)).toEqual({ status: 'unreachable' });
    server = createServer().listen(0);
  });
});

describe('otariSignIn', () => {
  const endpoints = () => otariEndpoints(origin, '/api/v1');

  it('says none when the server has no app sign-in endpoint', async () => {
    handler = () => ({ status: 404 });
    expect(await otariSignIn(endpoints(), 'skink')).toBe('none');
  });

  it('says none when the server refuses both the client ID and an open app', async () => {
    fakeOtari();
    expect(await otariSignIn(endpoints(), 'skink')).toBe('none');
  });

  it('says registered when the server knows the client ID', async () => {
    fakeOtari({ registered: ['skink'], open: true });
    expect(await otariSignIn(endpoints(), 'skink')).toBe('registered');
  });

  it('says open when the server takes the callback origin as the client ID', async () => {
    fakeOtari({ open: true });
    expect(await otariSignIn(endpoints(), 'skink')).toBe('open');
  });

  it('never counts an error as sign-in', async () => {
    for (const status of [400, 401, 403, 500]) {
      handler = () => ({ status });
      expect(await otariSignIn(endpoints(), 'skink')).toBe('none');
    }
  });
});

describe('listOtariModels', () => {
  it('lists model IDs with the key as a bearer token', async () => {
    handler = () => ({
      status: 200,
      json: { data: [{ id: 'ollama:qwen3' }, { id: 'ollama:llama3.2' }] },
    });
    const api = otariEndpoints(origin, '/api/v1').api;
    expect(await listOtariModels(api, 'sk-test')).toEqual({
      ok: true,
      models: ['ollama:qwen3', 'ollama:llama3.2'],
    });
    expect(seen[0]).toMatchObject({ url: '/api/v1/models', auth: 'Bearer sk-test' });
  });

  it('keeps only chat models that can call tools', async () => {
    handler = () => ({
      status: 200,
      json: {
        data: [
          { id: 'mistralai/mistral-large-4', type: 'chat', supported_parameters: ['tools'] },
          { id: 'alibaba/qwen-image', type: 'image', supported_parameters: [] },
          { id: 'alibaba/qwen3-tts', type: 'speech' },
          { id: 'old/no-tools', type: 'chat', supported_parameters: ['temperature'] },
          { id: 'ollama:qwen3' },
        ],
      },
    });
    expect(await listOtariModels(otariEndpoints(origin, '/api/v1').api, 'sk')).toEqual({
      ok: true,
      models: ['mistralai/mistral-large-4', 'ollama:qwen3'],
    });
  });

  it('says when the key is refused', async () => {
    handler = () => ({ status: 401 });
    expect(await listOtariModels(otariEndpoints(origin, '/api/v1').api, 'bad')).toEqual({
      ok: false,
      reason: 'unauthorized',
    });
  });
});

describe('probeOtariToolCalling', () => {
  const api = () => otariEndpoints(origin, '/api/v1').api;
  const completion = { choices: [{ message: { role: 'assistant', content: 'OK' } }] };

  it('passes a model that accepts a tool', async () => {
    handler = () => ({ status: 200, json: completion });
    expect(await probeOtariToolCalling(api(), 'sk', 'ollama:qwen3')).toBe('supported');
    const sent = JSON.parse(seen[0].body);
    expect(sent.model).toBe('ollama:qwen3');
    expect(sent.tools).toHaveLength(1);
    expect(seen[0]).toMatchObject({ url: '/api/v1/chat/completions', auth: 'Bearer sk' });
  });

  it('fails a model that only works without tools', async () => {
    handler = (_req, body) =>
      JSON.parse(body).tools
        ? { status: 400, json: { error: 'does not support tools' } }
        : { status: 200, json: completion };
    expect(await probeOtariToolCalling(api(), 'sk', 'ollama:gemma')).toBe('unsupported');
  });

  it('does not blame the model for a refused key or an outage', async () => {
    handler = () => ({ status: 401 });
    expect(await probeOtariToolCalling(api(), 'sk', 'm')).toBe('unauthorized');
    handler = () => ({ status: 503 });
    expect(await probeOtariToolCalling(api(), 'sk', 'm')).toBe('error');
  });
});

describe('runOtariOAuth', () => {
  const fakeTokenEndpoint = () => fakeOtari({ registered: ['skink'] });
  const skink = { kind: 'registered', id: 'skink' } as const;

  it('connects with PKCE through a loopback redirect', async () => {
    const token = fakeTokenEndpoint();
    const result = await runOtariOAuth({
      endpoints: otariEndpoints(origin, '/api/v1'),
      client: skink,
      timeoutMs: 5000,
      openUrl: async (url: string) => {
        const authorize = new URL(url);
        expect(authorize.origin + authorize.pathname).toBe(`${origin}/api/v1/oauth/apps/authorize`);
        const p = authorize.searchParams;
        expect(p.get('client_id')).toBe('skink');
        expect(p.get('response_type')).toBe('code');
        expect(p.get('code_challenge_method')).toBe('S256');
        const redirect = new URL(p.get('redirect_uri')!);
        expect(redirect.hostname).toBe('localhost');
        expect(redirect.pathname).toBe('/');
        token.setChallenge(p.get('code_challenge')!);
        const back = await get(`${redirect.href}?code=the-code&state=${p.get('state')}`);
        expect(back.status).toBe(200);
      },
    });
    expect(result).toEqual({ ok: true, key: 'otari-key-1', manageUrl: null });
  });

  it('ignores callbacks with the wrong state or Host, and keeps waiting for the real one', async () => {
    const token = fakeTokenEndpoint();
    const result = await runOtariOAuth({
      endpoints: otariEndpoints(origin, '/api/v1'),
      client: skink,
      timeoutMs: 5000,
      openUrl: async (url: string) => {
        const p = new URL(url).searchParams;
        token.setChallenge(p.get('code_challenge')!);
        const redirect = p.get('redirect_uri')!;
        expect((await get(`${redirect}?code=evil&state=wrong`)).status).toBe(400);
        expect(
          (await get(`${redirect}?code=the-code&state=${p.get('state')}`, 'evil.example')).status
        ).toBe(403);
        expect((await get(`${redirect}favicon.ico`)).status).toBe(404);
        expect((await get(`${redirect}?code=the-code&state=${p.get('state')}`)).status).toBe(200);
      },
    });
    expect(result).toEqual({ ok: true, key: 'otari-key-1', manageUrl: null });
  });

  it('closes the listener once it is done', async () => {
    const token = fakeTokenEndpoint();
    let redirect = '';
    await runOtariOAuth({
      endpoints: otariEndpoints(origin, '/api/v1'),
      client: skink,
      timeoutMs: 5000,
      openUrl: async (url: string) => {
        const p = new URL(url).searchParams;
        token.setChallenge(p.get('code_challenge')!);
        redirect = p.get('redirect_uri')!;
        await get(`${redirect}?code=the-code&state=${p.get('state')}`);
      },
    });
    await expect(get(redirect)).rejects.toThrow();
  });

  it('reports a refusal from the server', async () => {
    fakeTokenEndpoint();
    const result = await runOtariOAuth({
      endpoints: otariEndpoints(origin, '/api/v1'),
      client: skink,
      timeoutMs: 5000,
      openUrl: async (url: string) => {
        const p = new URL(url).searchParams;
        await get(`${p.get('redirect_uri')}?error=server_error&state=${p.get('state')}`);
      },
    });
    expect(result).toEqual({ ok: false, reason: 'denied' });
  });

  it('counts declining on the consent screen as cancelling', async () => {
    fakeTokenEndpoint();
    const result = await runOtariOAuth({
      endpoints: otariEndpoints(origin, '/api/v1'),
      client: skink,
      timeoutMs: 5000,
      openUrl: async (url: string) => {
        const p = new URL(url).searchParams;
        await get(`${p.get('redirect_uri')}?error=access_denied&state=${p.get('state')}`);
      },
    });
    expect(result).toEqual({ ok: false, reason: 'cancelled' });
  });

  it('accepts a callback whose issuer is the server it signed in to', async () => {
    const token = fakeTokenEndpoint();
    const result = await runOtariOAuth({
      endpoints: otariEndpoints(origin, '/api/v1'),
      client: skink,
      timeoutMs: 5000,
      openUrl: async (url: string) => {
        const p = new URL(url).searchParams;
        token.setChallenge(p.get('code_challenge')!);
        const iss = encodeURIComponent(origin);
        await get(`${p.get('redirect_uri')}?code=the-code&state=${p.get('state')}&iss=${iss}`);
      },
    });
    expect(result).toEqual({ ok: true, key: 'otari-key-1', manageUrl: null });
  });

  it('refuses a code from a different issuer, and never exchanges it', async () => {
    const token = fakeTokenEndpoint();
    const result = await runOtariOAuth({
      endpoints: otariEndpoints(origin, '/api/v1'),
      client: skink,
      timeoutMs: 5000,
      openUrl: async (url: string) => {
        const p = new URL(url).searchParams;
        token.setChallenge(p.get('code_challenge')!);
        const iss = encodeURIComponent('https://evil.example');
        await get(`${p.get('redirect_uri')}?code=the-code&state=${p.get('state')}&iss=${iss}`);
      },
    });
    expect(result).toEqual({ ok: false, reason: 'error' });
    expect(seen.some((r) => r.url === '/api/v1/oauth/apps/token')).toBe(false);
  });

  it('refuses a callback that repeats iss', async () => {
    const token = fakeTokenEndpoint();
    const result = await runOtariOAuth({
      endpoints: otariEndpoints(origin, '/api/v1'),
      client: skink,
      timeoutMs: 5000,
      openUrl: async (url: string) => {
        const p = new URL(url).searchParams;
        token.setChallenge(p.get('code_challenge')!);
        const iss = encodeURIComponent(origin);
        await get(
          `${p.get('redirect_uri')}?code=the-code&state=${p.get('state')}&iss=${iss}&iss=x`
        );
      },
    });
    expect(result).toEqual({ ok: false, reason: 'error' });
  });

  it('signs in as an open app with the callback origin as the client ID', async () => {
    const token = fakeOtari({ open: true });
    const result = await runOtariOAuth({
      endpoints: otariEndpoints(origin, '/api/v1'),
      client: { kind: 'open' },
      timeoutMs: 5000,
      openUrl: async (url: string) => {
        const p = new URL(url).searchParams;
        const redirect = new URL(p.get('redirect_uri')!);
        expect(p.get('client_id')).toBe(redirect.origin);
        expect(redirect.pathname).toBe('/');
        token.setChallenge(p.get('code_challenge')!);
        await get(`${redirect.href}?code=the-code&state=${p.get('state')}`);
      },
    });
    expect(result).toEqual({ ok: true, key: 'otari-key-1', manageUrl: null });
  });

  it('reports a failed code exchange', async () => {
    fakeTokenEndpoint();
    const result = await runOtariOAuth({
      endpoints: otariEndpoints(origin, '/api/v1'),
      client: skink,
      timeoutMs: 5000,
      openUrl: async (url: string) => {
        const p = new URL(url).searchParams;
        await get(`${p.get('redirect_uri')}?code=wrong-code&state=${p.get('state')}`);
      },
    });
    expect(result).toEqual({ ok: false, reason: 'token' });
  });

  it('gives up after the timeout', async () => {
    const result = await runOtariOAuth({
      endpoints: otariEndpoints(origin, '/api/v1'),
      client: skink,
      timeoutMs: 200,
      openUrl: async () => {},
    });
    expect(result).toEqual({ ok: false, reason: 'timeout' });
  });

  it('stays cancelled when the cancel comes while the code is being exchanged', async () => {
    const token = fakeTokenEndpoint();
    const controller = new AbortController();
    const result = await runOtariOAuth({
      endpoints: otariEndpoints(origin, '/api/v1'),
      client: skink,
      timeoutMs: 5000,
      signal: controller.signal,
      openUrl: async (url: string) => {
        const p = new URL(url).searchParams;
        token.setChallenge(p.get('code_challenge')!);
        await get(`${p.get('redirect_uri')}?code=the-code&state=${p.get('state')}`);
        controller.abort();
      },
    });
    expect(result).toEqual({ ok: false, reason: 'cancelled' });
  });

  it('stops when cancelled', async () => {
    const controller = new AbortController();
    const result = await runOtariOAuth({
      endpoints: otariEndpoints(origin, '/api/v1'),
      client: skink,
      timeoutMs: 5000,
      signal: controller.signal,
      openUrl: async () => {
        controller.abort();
      },
    });
    expect(result).toEqual({ ok: false, reason: 'cancelled' });
  });
});

describe('registerOtariIpc', () => {
  type Handle = (event: unknown, ...args: unknown[]) => Promise<unknown>;
  let handlers: Map<string, Handle>;
  let opened: string[];

  beforeEach(() => {
    handlers = new Map();
    opened = [];
  });

  let kept: Map<string, OtariKeyRecord>;

  function register(onOpen: (url: string) => Promise<void> = async () => {}) {
    const ipcMain = { handle: (channel: string, fn: Handle) => handlers.set(channel, fn) };
    kept = new Map();
    registerOtariIpc(
      ipcMain as never,
      async (url) => {
        opened.push(url);
        await onOpen(url);
      },
      {
        get: (api) => kept.get(api),
        set: (api, record) => void kept.set(api, record),
        delete: (api) => void kept.delete(api),
        keyed: () => [],
        saved: () => [],
      }
    );
  }

  const call = (channel: string, ...args: unknown[]) => handlers.get(channel)!({}, ...args);

  /** Plays the browser: consents and follows the redirect back. */
  function consent(token: { setChallenge: (value: string) => void }) {
    return async (url: string) => {
      const p = new URL(url).searchParams;
      if (!p.get('redirect_uri')) return;
      token.setChallenge(p.get('code_challenge')!);
      await get(`${p.get('redirect_uri')}?code=the-code&state=${p.get('state')}`);
    };
  }

  it('reports sign-in for a server with open apps', async () => {
    const otari = fakeOtari({ open: true });
    const previous = handler;
    handler = (req, body) => (req.url === '/api/v1/models' ? { status: 401 } : previous(req, body));
    register(consent(otari));
    expect(await call(OTARI_IPC.check, `${origin}/api/v1`, 'skink')).toMatchObject({
      status: 'found',
      signIn: true,
    });
  });

  it('reports no sign-in for a server that refuses every client', async () => {
    fakeOtari();
    const previous = handler;
    handler = (req, body) => (req.url === '/api/v1/models' ? { status: 401 } : previous(req, body));
    register();
    expect(await call(OTARI_IPC.check, `${origin}/api/v1`, 'skink')).toMatchObject({
      status: 'found',
      signIn: false,
    });
  });

  it('connects with the client ID when the server knows it', async () => {
    const otari = fakeOtari({ registered: ['skink'], open: true });
    register(consent(otari));
    expect(await call(OTARI_IPC.connect, `${origin}/api/v1`, 'skink')).toEqual({
      ok: true,
      key: 'otari-key-1',
      manageUrl: null,
    });
    expect(new URL(opened[0]).searchParams.get('client_id')).toBe('skink');
  });

  it('connects as an open app when the server does not know the client ID', async () => {
    const otari = fakeOtari({ open: true });
    register(consent(otari));
    expect(await call(OTARI_IPC.connect, `${origin}/api/v1`, 'skink')).toEqual({
      ok: true,
      key: 'otari-key-1',
      manageUrl: null,
    });
    const p = new URL(opened[0]).searchParams;
    expect(p.get('client_id')).toBe(new URL(p.get('redirect_uri')!).origin);
  });

  it('stays cancelled when Cancel comes while the server is still being checked', async () => {
    const otari = fakeOtari({ open: true });
    const answer = handler;
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    handler = async (req, body) => {
      if (req.url?.startsWith('/api/v1/oauth/apps/authorize')) await held;
      return answer(req, body);
    };
    register(consent(otari));
    const connecting = call(OTARI_IPC.connect, `${origin}/api/v1`, 'skink');
    await new Promise((resolve) => setTimeout(resolve, 50));
    await call(OTARI_IPC.cancelConnect);
    release();
    expect(await connecting).toEqual({ ok: false, reason: 'cancelled' });
    expect(opened).toEqual([]);
  });

  it('stays cancelled when Cancel comes while the server is still being found', async () => {
    const otari = fakeOtari({ open: true });
    const answer = handler;
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    handler = async (req, body) => {
      if (req.url === '/api/v1/models') {
        await held;
        return { status: 401 };
      }
      return answer(req, body);
    };
    register(consent(otari));
    const connecting = call(OTARI_IPC.connect, origin, 'skink');
    await new Promise((resolve) => setTimeout(resolve, 50));
    await call(OTARI_IPC.cancelConnect);
    release();
    expect(await connecting).toEqual({ ok: false, reason: 'cancelled' });
    expect(opened).toEqual([]);
  });

  it('lets a second Connect replace the first, and still cancels the second', async () => {
    const otari = fakeOtari({ open: true });
    const answer = handler;
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    handler = async (req, body) => {
      if (req.url?.startsWith('/api/v1/oauth/apps/authorize')) await held;
      return answer(req, body);
    };
    register(consent(otari));
    const first = call(OTARI_IPC.connect, `${origin}/api/v1`, 'skink');
    await new Promise((resolve) => setTimeout(resolve, 50));
    const second = call(OTARI_IPC.connect, `${origin}/api/v1`, 'skink');
    await new Promise((resolve) => setTimeout(resolve, 50));
    await call(OTARI_IPC.cancelConnect);
    release();
    expect(await first).toEqual({ ok: false, reason: 'cancelled' });
    expect(await second).toEqual({ ok: false, reason: 'cancelled' });
    expect(opened).toEqual([]);
  });

  it('never opens the browser when the server offers no sign-in', async () => {
    fakeOtari();
    register();
    expect(await call(OTARI_IPC.connect, `${origin}/api/v1`, 'skink')).toEqual({
      ok: false,
      reason: 'error',
    });
    expect(opened).toEqual([]);
  });

  describe('the key a sign-in issues', () => {
    const consentAt = (otari: ReturnType<typeof fakeOtari>) => consent(otari);
    const api = () => `${origin}/api/v1`;

    async function signIn(otari: ReturnType<typeof fakeOtari>) {
      register(consentAt(otari));
      const result = await call(OTARI_IPC.connect, api(), 'skink');
      opened.length = 0;
      return result as { ok: boolean; key?: string };
    }

    it('keeps it, with where to manage it, once the provider is saved', async () => {
      const otari = fakeOtari({ open: true, manageUrl: `${origin}/dashboard/keys/1` });
      const result = await signIn(otari);
      expect(await call(OTARI_IPC.keyInfo, api())).toEqual({
        provider: null,
        revocable: false,
        manageable: false,
      });
      await call(OTARI_IPC.saved, api(), result.key, 'custom_otari__otari_ai');
      expect(kept.get(api())).toEqual({
        provider: 'custom_otari__otari_ai',
        key: 'otari-key-1',
        manageUrl: `${origin}/dashboard/keys/1`,
      });
      expect(await call(OTARI_IPC.keyInfo, api())).toEqual({
        provider: 'custom_otari__otari_ai',
        revocable: true,
        manageable: true,
      });
    });

    it('never keeps a pasted key', async () => {
      fakeOtari({ open: true });
      register();
      await call(OTARI_IPC.saved, api(), 'pasted-key', 'custom_otari__otari_ai');
      expect(kept.get(api())).toEqual({
        provider: 'custom_otari__otari_ai',
        key: null,
        manageUrl: null,
      });
      expect(seen.filter((r) => r.url.includes('revoke'))).toEqual([]);
    });

    it('revokes the kept key on Disconnect, and forgets it', async () => {
      const otari = fakeOtari({ open: true });
      await call(OTARI_IPC.saved, api(), (await signIn(otari)).key, 'custom_otari__otari_ai');
      expect(await call(OTARI_IPC.disconnect, api())).toBe('revoked');
      expect(otari.revoked).toEqual(['otari-key-1']);
      expect(seen.at(-1)).toMatchObject({ method: 'POST', url: '/api/v1/oauth/apps/revoke' });
      expect(kept.size).toBe(0);
    });

    it('keeps the key and says so when revoking fails', async () => {
      const otari = fakeOtari({ open: true, revokeStatus: 503 });
      await call(OTARI_IPC.saved, api(), (await signIn(otari)).key, 'custom_otari__otari_ai');
      expect(await call(OTARI_IPC.disconnect, api())).toBe('failed');
      expect(kept.get(api())?.key).toBe('otari-key-1');
    });

    it('forgets a provider it saved with a pasted key on Disconnect, revoking nothing', async () => {
      fakeOtari({ open: true });
      register();
      await call(OTARI_IPC.saved, api(), 'pasted-key', 'custom_otari__otari_ai');
      expect(await call(OTARI_IPC.disconnect, api())).toBe('none');
      expect(kept.size).toBe(0);
      expect(seen.filter((r) => r.url.includes('revoke'))).toEqual([]);
    });

    it('has nothing to revoke for a key it never issued', async () => {
      fakeOtari({ open: true });
      register();
      expect(await call(OTARI_IPC.disconnect, api())).toBe('none');
      expect(seen).toEqual([]);
    });

    it('revokes the old key after a new sign-in is saved', async () => {
      const otari = fakeOtari({ open: true });
      await call(OTARI_IPC.saved, api(), (await signIn(otari)).key, 'custom_otari__otari_ai');
      otari.setToken('otari-key-2');
      const again = (await call(OTARI_IPC.connect, api(), 'skink')) as { key: string };
      expect(otari.revoked).toEqual([]);
      await call(OTARI_IPC.saved, api(), again.key, 'custom_otari__otari_ai');
      expect(otari.revoked).toEqual(['otari-key-1']);
      expect(kept.get(api())?.key).toBe('otari-key-2');
    });

    it('revokes its own key when a pasted key replaces it', async () => {
      const otari = fakeOtari({ open: true });
      await call(OTARI_IPC.saved, api(), (await signIn(otari)).key, 'custom_otari__otari_ai');
      await call(OTARI_IPC.saved, api(), 'pasted-key', 'custom_otari__otari_ai');
      expect(otari.revoked).toEqual(['otari-key-1']);
      expect(kept.get(api())?.key).toBeNull();
    });

    it('opens the manage page on the same server', async () => {
      const otari = fakeOtari({ open: true, manageUrl: `${origin}/dashboard/keys/1` });
      await call(OTARI_IPC.saved, api(), (await signIn(otari)).key, 'custom_otari__otari_ai');
      expect(await call(OTARI_IPC.openManage, api())).toBe(true);
      expect(opened).toEqual([`${origin}/dashboard/keys/1`]);
    });

    it('never opens a manage page on another site', async () => {
      const otari = fakeOtari({ open: true, manageUrl: 'https://elsewhere.example/keys' });
      await call(OTARI_IPC.saved, api(), (await signIn(otari)).key, 'custom_otari__otari_ai');
      expect(await call(OTARI_IPC.keyInfo, api())).toEqual({
        provider: 'custom_otari__otari_ai',
        revocable: true,
        manageable: false,
      });
      expect(await call(OTARI_IPC.openManage, api())).toBe(false);
      expect(opened).toEqual([]);
    });
  });
});
