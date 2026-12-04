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
  otariSupportsSignIn,
  probeOtariToolCalling,
  runOtariOAuth,
} from './otariMain';
import { otariEndpoints } from './otariAddress';

type Handler = (req: IncomingMessage, body: string) => { status: number; json?: unknown };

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
    req.on('end', () => {
      seen.push({
        method: req.method ?? '',
        url: req.url ?? '',
        auth: req.headers.authorization,
        body,
      });
      const { status, json } = handler(req, body);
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

describe('otariSupportsSignIn', () => {
  const endpoints = () => otariEndpoints(origin, '/api/v1');

  it('says no when the server has no app sign-in endpoint', async () => {
    handler = () => ({ status: 404 });
    expect(await otariSupportsSignIn(endpoints())).toBe(false);
  });

  it('says yes when the endpoint is there, whether it answers, refuses or redirects', async () => {
    for (const status of [200, 302, 400, 401]) {
      handler = (req) =>
        req.url?.startsWith('/api/v1/oauth/apps/authorize') ? { status } : { status: 404 };
      expect(await otariSupportsSignIn(endpoints())).toBe(true);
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
  function fakeTokenEndpoint(accessToken = 'otari-key-1') {
    let challenge = '';
    handler = (req, body) => {
      if (req.url !== '/api/v1/oauth/apps/token') return { status: 404 };
      const form = new URLSearchParams(body);
      const verifier = form.get('code_verifier') ?? '';
      const computed = createHash('sha256').update(verifier).digest('base64url');
      if (
        form.get('grant_type') !== 'authorization_code' ||
        form.get('code') !== 'the-code' ||
        form.get('client_id') !== 'skink' ||
        computed !== challenge
      ) {
        return { status: 400, json: { error: 'invalid_grant' } };
      }
      return { status: 200, json: { access_token: accessToken, token_type: 'bearer' } };
    };
    return { setChallenge: (value: string) => (challenge = value) };
  }

  it('connects with PKCE through a loopback redirect', async () => {
    const token = fakeTokenEndpoint();
    const result = await runOtariOAuth({
      endpoints: otariEndpoints(origin, '/api/v1'),
      clientId: 'skink',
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
    expect(result).toEqual({ ok: true, key: 'otari-key-1' });
  });

  it('ignores callbacks with the wrong state or Host, and keeps waiting for the real one', async () => {
    const token = fakeTokenEndpoint();
    const result = await runOtariOAuth({
      endpoints: otariEndpoints(origin, '/api/v1'),
      clientId: 'skink',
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
    expect(result).toEqual({ ok: true, key: 'otari-key-1' });
  });

  it('closes the listener once it is done', async () => {
    const token = fakeTokenEndpoint();
    let redirect = '';
    await runOtariOAuth({
      endpoints: otariEndpoints(origin, '/api/v1'),
      clientId: 'skink',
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
      clientId: 'skink',
      timeoutMs: 5000,
      openUrl: async (url: string) => {
        const p = new URL(url).searchParams;
        await get(`${p.get('redirect_uri')}?error=access_denied&state=${p.get('state')}`);
      },
    });
    expect(result).toEqual({ ok: false, reason: 'denied' });
  });

  it('reports a failed code exchange', async () => {
    fakeTokenEndpoint();
    const result = await runOtariOAuth({
      endpoints: otariEndpoints(origin, '/api/v1'),
      clientId: 'skink',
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
      clientId: 'skink',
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
      clientId: 'skink',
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
      clientId: 'skink',
      timeoutMs: 5000,
      signal: controller.signal,
      openUrl: async () => {
        controller.abort();
      },
    });
    expect(result).toEqual({ ok: false, reason: 'cancelled' });
  });
});
