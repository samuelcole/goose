// Main-process side of connecting to an Otari gateway: finding it, OAuth with
// PKCE through a loopback redirect, listing models, and checking a model can
// call tools (goose needs tool calling). Runs here rather than in the
// renderer so requests aren't subject to the page's CORS, and so the
// loopback listener can exist at all.
import { createHash, randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { IpcMain } from 'electron';
import {
  OTARI_API_PREFIXES,
  otariEndpoints,
  otariOperator,
  parseOtariAddress,
  type OtariApiPrefix,
  type OtariEndpoints,
  type OtariOperator,
} from './otariAddress';

const REQUEST_TIMEOUT_MS = 10_000;
const PROBE_TIMEOUT_MS = 60_000;
export const OAUTH_TIMEOUT_MS = 5 * 60_000;

export type OtariDetection =
  { status: 'found'; prefix: OtariApiPrefix } | { status: 'unreachable' | 'not-otari' };

export type OtariModelList =
  { ok: true; models: string[] } | { ok: false; reason: 'unauthorized' | 'error' };

export type OtariToolSupport = 'supported' | 'unsupported' | 'unauthorized' | 'error';

export type OtariOAuthResult =
  | { ok: true; key: string }
  | { ok: false; reason: 'denied' | 'token' | 'timeout' | 'cancelled' | 'error' };

function otariFetch(
  url: string,
  init: Parameters<typeof fetch>[1],
  timeoutMs: number
): Promise<Response> {
  return fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(timeoutMs) });
}

/**
 * Looks for Otari's API under each prefix, or only the one the user typed.
 * A 401 counts as found: the server is there and wants a key.
 */
export async function detectOtari(
  origin: string,
  prefix: OtariApiPrefix | null
): Promise<OtariDetection> {
  for (const candidate of prefix ? [prefix] : OTARI_API_PREFIXES) {
    let response: Response;
    try {
      response = await otariFetch(otariEndpoints(origin, candidate).models, {}, REQUEST_TIMEOUT_MS);
    } catch {
      return { status: 'unreachable' };
    }
    if (response.ok || response.status === 401 || response.status === 403) {
      return { status: 'found', prefix: candidate };
    }
  }
  return { status: 'not-otari' };
}

/**
 * Whether the server offers OAuth sign-in for apps. Older Otari releases
 * (0.54 and earlier) don't, and opening a browser to a 404 would leave the
 * user waiting for nothing, so the connect screen asks for a key instead.
 */
export async function otariSupportsSignIn(endpoints: OtariEndpoints): Promise<boolean> {
  try {
    const response = await fetch(endpoints.authorize, {
      redirect: 'manual',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    await response.body?.cancel();
    return response.status !== 404 && response.status !== 405;
  } catch {
    return false;
  }
}

export async function listOtariModels(api: string, key: string): Promise<OtariModelList> {
  try {
    const response = await otariFetch(
      `${api}/models`,
      { headers: { authorization: `Bearer ${key}` } },
      REQUEST_TIMEOUT_MS
    );
    if (response.status === 401 || response.status === 403)
      return { ok: false, reason: 'unauthorized' };
    if (!response.ok) return { ok: false, reason: 'error' };
    const body = (await response.json()) as { data?: { id?: unknown }[] };
    const models = (body.data ?? [])
      .map((model) => model.id)
      .filter((id): id is string => typeof id === 'string' && id.length > 0);
    return { ok: true, models };
  } catch {
    return { ok: false, reason: 'error' };
  }
}

const PROBE_TOOL = {
  type: 'function',
  function: {
    name: 'get_current_time',
    description: 'Returns the current time.',
    parameters: { type: 'object', properties: {} },
  },
};

async function probeCompletion(
  api: string,
  key: string,
  model: string,
  withTools: boolean
): Promise<number> {
  const response = await otariFetch(
    `${api}/chat/completions`,
    {
      method: 'POST',
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        model,
        messages: [{ role: 'user', content: 'Reply with OK.' }],
        max_tokens: 16,
        stream: false,
        ...(withTools ? { tools: [PROBE_TOOL] } : {}),
      }),
    },
    PROBE_TIMEOUT_MS
  );
  await response.body?.cancel();
  return response.status;
}

/**
 * Sends one request offering a tool. If that's refused for a reason other
 * than the key or load, the same request without the tool tells a model
 * that can't take tools apart from a server that's failing.
 */
export async function probeOtariToolCalling(
  api: string,
  key: string,
  model: string
): Promise<OtariToolSupport> {
  try {
    const withTools = await probeCompletion(api, key, model, true);
    if (withTools >= 200 && withTools < 300) return 'supported';
    if (withTools === 401 || withTools === 403) return 'unauthorized';
    if (withTools === 408 || withTools === 429 || withTools >= 500) return 'error';
    const withoutTools = await probeCompletion(api, key, model, false);
    return withoutTools >= 200 && withoutTools < 300 ? 'unsupported' : 'error';
  } catch {
    return 'error';
  }
}

export interface OtariOAuthOptions {
  endpoints: OtariEndpoints;
  clientId: string;
  timeoutMs: number;
  openUrl: (url: string) => Promise<void>;
  signal?: AbortSignal;
}

const CALLBACK_PAGE =
  '<!doctype html><meta charset="utf-8"><title>Skink</title>' +
  '<p style="font-family:system-ui;margin:3em">You can close this tab and go back to Skink.</p>';

/**
 * OAuth 2 authorization code with S256 PKCE. The redirect lands on a
 * listener bound to 127.0.0.1 on a free port, which only accepts a request
 * addressed to itself (the Host check stops DNS rebinding) carrying the
 * state it issued; anything else is turned away and the wait goes on.
 * Otari returns a long-lived key with no refresh token.
 */
export async function runOtariOAuth(options: OtariOAuthOptions): Promise<OtariOAuthResult> {
  const verifier = randomBytes(48).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const state = randomBytes(24).toString('base64url');

  let settle: (outcome: { code: string } | { error: OtariOAuthResult & { ok: false } }) => void;
  const callback = new Promise<{ code: string } | { error: OtariOAuthResult & { ok: false } }>(
    (resolve) => (settle = resolve)
  );

  let port = 0;
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const host = req.headers.host ?? '';
    if (host !== `localhost:${port}` && host !== `127.0.0.1:${port}`) {
      res.writeHead(403).end();
      return;
    }
    const url = new URL(req.url ?? '/', `http://localhost:${port}`);
    if (url.pathname !== '/') {
      res.writeHead(404).end();
      return;
    }
    if (url.searchParams.get('state') !== state) {
      res.writeHead(400).end();
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(CALLBACK_PAGE);
    const code = url.searchParams.get('code');
    if (url.searchParams.get('error') || !code) {
      settle({ error: { ok: false, reason: 'denied' } });
    } else {
      settle({ code });
    }
  });

  const timer = setTimeout(
    () => settle({ error: { ok: false, reason: 'timeout' } }),
    options.timeoutMs
  );
  const onAbort = () => settle({ error: { ok: false, reason: 'cancelled' } });
  options.signal?.addEventListener('abort', onAbort);

  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    port = (server.address() as AddressInfo).port;
    const redirectUri = `http://localhost:${port}/`;

    const authorize = new URL(options.endpoints.authorize);
    authorize.search = new URLSearchParams({
      client_id: options.clientId,
      response_type: 'code',
      redirect_uri: redirectUri,
      state,
      code_challenge: challenge,
      code_challenge_method: 'S256',
    }).toString();
    await options.openUrl(authorize.toString());

    const outcome = await callback;
    if ('error' in outcome) return outcome.error;
    const exchanged = await exchangeCode(options, outcome.code, verifier, redirectUri);
    return options.signal?.aborted ? { ok: false, reason: 'cancelled' } : exchanged;
  } catch {
    return { ok: false, reason: 'error' };
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', onAbort);
    server.closeAllConnections();
    server.close();
  }
}

async function exchangeCode(
  options: OtariOAuthOptions,
  code: string,
  verifier: string,
  redirectUri: string
): Promise<OtariOAuthResult> {
  try {
    const response = await otariFetch(
      options.endpoints.token,
      {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          client_id: options.clientId,
          code,
          code_verifier: verifier,
          redirect_uri: redirectUri,
        }).toString(),
      },
      REQUEST_TIMEOUT_MS
    );
    if (!response.ok) return { ok: false, reason: 'token' };
    const body = (await response.json()) as { access_token?: unknown };
    return typeof body.access_token === 'string' && body.access_token.length > 0
      ? { ok: true, key: body.access_token }
      : { ok: false, reason: 'token' };
  } catch {
    return { ok: false, reason: 'token' };
  }
}

export type OtariServerCheck =
  | {
      status: 'found';
      origin: string;
      prefix: OtariApiPrefix;
      operator: OtariOperator;
      signIn: boolean;
    }
  | { status: 'unreachable' | 'not-otari'; origin: string; operator: OtariOperator }
  | { status: 'invalid' | 'insecure' };

export interface OtariIpcBridge {
  check: (address: string) => Promise<OtariServerCheck>;
  connect: (address: string, clientId: string) => Promise<OtariOAuthResult>;
  cancelConnect: () => Promise<void>;
  listModels: (address: string, key: string) => Promise<OtariModelList>;
  probeTools: (address: string, key: string, model: string) => Promise<OtariToolSupport>;
}

export const OTARI_IPC = {
  check: 'skink-otari:check',
  connect: 'skink-otari:connect',
  cancelConnect: 'skink-otari:cancel-connect',
  listModels: 'skink-otari:list-models',
  probeTools: 'skink-otari:probe-tools',
} as const;

/**
 * Every handler re-parses the address it's given, so the renderer can only
 * reach an HTTPS server or one on this machine, and only Otari's endpoints.
 */
export function registerOtariIpc(ipcMain: IpcMain, openUrl: (url: string) => Promise<void>): void {
  let pending: AbortController | null = null;

  async function resolveApi(address: string): Promise<string | null> {
    const parsed = parseOtariAddress(address);
    if (!parsed.ok) return null;
    if (parsed.prefix) return otariEndpoints(parsed.origin, parsed.prefix).api;
    const found = await detectOtari(parsed.origin, null);
    return found.status === 'found' ? otariEndpoints(parsed.origin, found.prefix).api : null;
  }

  ipcMain.handle(OTARI_IPC.check, async (_event, address: string): Promise<OtariServerCheck> => {
    const parsed = parseOtariAddress(String(address));
    if (!parsed.ok) return { status: parsed.reason };
    const operator = otariOperator(parsed.origin);
    const found = await detectOtari(parsed.origin, parsed.prefix);
    if (found.status !== 'found') return { status: found.status, origin: parsed.origin, operator };
    const signIn = await otariSupportsSignIn(otariEndpoints(parsed.origin, found.prefix));
    return { status: 'found', origin: parsed.origin, prefix: found.prefix, operator, signIn };
  });

  ipcMain.handle(OTARI_IPC.connect, async (_event, address: string, clientId: string) => {
    const parsed = parseOtariAddress(String(address));
    const id = String(clientId).trim();
    if (!parsed.ok || !id) return { ok: false, reason: 'error' } satisfies OtariOAuthResult;
    const found = parsed.prefix
      ? { status: 'found' as const, prefix: parsed.prefix }
      : await detectOtari(parsed.origin, null);
    if (found.status !== 'found') return { ok: false, reason: 'error' } satisfies OtariOAuthResult;

    pending?.abort();
    const controller = new AbortController();
    pending = controller;
    try {
      return await runOtariOAuth({
        endpoints: otariEndpoints(parsed.origin, found.prefix),
        clientId: id,
        timeoutMs: OAUTH_TIMEOUT_MS,
        openUrl,
        signal: controller.signal,
      });
    } finally {
      if (pending === controller) pending = null;
    }
  });

  ipcMain.handle(OTARI_IPC.cancelConnect, () => {
    pending?.abort();
    pending = null;
  });

  ipcMain.handle(OTARI_IPC.listModels, async (_event, address: string, key: string) => {
    const api = await resolveApi(String(address));
    return api
      ? listOtariModels(api, String(key))
      : ({ ok: false, reason: 'error' } satisfies OtariModelList);
  });

  ipcMain.handle(
    OTARI_IPC.probeTools,
    async (_event, address: string, key: string, model: string): Promise<OtariToolSupport> => {
      const api = await resolveApi(String(address));
      return api ? probeOtariToolCalling(api, String(key), String(model)) : 'error';
    }
  );
}
