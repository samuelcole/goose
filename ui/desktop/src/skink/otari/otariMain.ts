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
  DEFAULT_OTARI_CLIENT_ID,
  OTARI_API_PREFIXES,
  otariEndpoints,
  otariOperator,
  parseOtariAddress,
  type OtariApiPrefix,
  type OtariEndpoints,
  type OtariOperator,
} from './otariAddress';
import type { OtariKeyStore } from './otariKeys';

const REQUEST_TIMEOUT_MS = 10_000;
const PROBE_TIMEOUT_MS = 60_000;
export const OAUTH_TIMEOUT_MS = 5 * 60_000;

export type OtariDetection =
  { status: 'found'; prefix: OtariApiPrefix } | { status: 'unreachable' | 'not-otari' };

export type OtariModelList =
  { ok: true; models: string[] } | { ok: false; reason: 'unauthorized' | 'error' };

export type OtariToolSupport = 'supported' | 'unsupported' | 'unauthorized' | 'error';

export type OtariOAuthResult =
  | { ok: true; key: string; manageUrl: string | null }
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
 * How an app can sign in: with a client ID the server has registered, as an
 * open app whose client ID is its callback origin, or not at all.
 */
export type OtariSignIn = 'registered' | 'open' | 'none';
export type OtariClient = { kind: 'registered'; id: string } | { kind: 'open' };

// Only used to ask the server whether it would start a sign-in. The port is
// arbitrary: registered loopback redirects may use any port (RFC 8252).
const PROBE_CALLBACK_ORIGIN = 'http://localhost:49152';

function pkcePair(): { verifier: string; challenge: string } {
  const verifier = randomBytes(48).toString('base64url');
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
}

function authorizeUrl(
  endpoints: OtariEndpoints,
  params: { clientId: string; redirectUri: string; state: string; challenge: string }
): string {
  const url = new URL(endpoints.authorize);
  url.search = new URLSearchParams({
    client_id: params.clientId,
    response_type: 'code',
    redirect_uri: params.redirectUri,
    state: params.state,
    code_challenge: params.challenge,
    code_challenge_method: 'S256',
  }).toString();
  return url.toString();
}

/**
 * Otari answers a well-formed request it would accept with a redirect to its
 * consent page, and anything else with an error, so only a redirect counts.
 * Nothing is granted without the user's consent, which this never reaches.
 */
async function authorizeAccepts(
  endpoints: OtariEndpoints,
  clientId: string,
  redirectUri: string
): Promise<boolean> {
  try {
    const response = await fetch(
      authorizeUrl(endpoints, {
        clientId,
        redirectUri,
        state: randomBytes(24).toString('base64url'),
        challenge: pkcePair().challenge,
      }),
      { redirect: 'manual', signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) }
    );
    await response.body?.cancel();
    return response.status >= 300 && response.status < 400;
  } catch {
    return false;
  }
}

/**
 * Older Otari releases (0.54 and earlier) have no app sign-in, and a server
 * that knows neither the client ID nor open apps refuses it. Either way,
 * opening a browser would only show the user an error page.
 */
export async function otariSignIn(
  endpoints: OtariEndpoints,
  clientId: string
): Promise<OtariSignIn> {
  const probeRedirect = `${PROBE_CALLBACK_ORIGIN}/`;
  if (await authorizeAccepts(endpoints, clientId, probeRedirect)) return 'registered';
  if (await authorizeAccepts(endpoints, PROBE_CALLBACK_ORIGIN, probeRedirect)) return 'open';
  return 'none';
}

interface OtariModelObject {
  id?: unknown;
  type?: unknown;
  supported_parameters?: unknown;
}

/**
 * Otari describes each model's `type` and its `supported_parameters`, where
 * `tools` means it can call tools, which goose needs. Older releases send
 * neither, and those models are kept; the tool probe still checks them.
 */
function canChatWithTools(model: OtariModelObject): boolean {
  if (model.type !== undefined && model.type !== null && model.type !== 'chat') return false;
  return !Array.isArray(model.supported_parameters) || model.supported_parameters.includes('tools');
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
    const body = (await response.json()) as { data?: OtariModelObject[] };
    const models = (body.data ?? [])
      .filter(canChatWithTools)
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
  client: OtariClient;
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
 * A callback naming a different issuer (RFC 9207) is a mix-up and ends the
 * sign-in; servers that predate `iss` don't send one. Otari returns a
 * long-lived key with no refresh token.
 */
export async function runOtariOAuth(options: OtariOAuthOptions): Promise<OtariOAuthResult> {
  const { verifier, challenge } = pkcePair();
  const issuer = new URL(options.endpoints.authorize).origin;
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
    const issuers = url.searchParams.getAll('iss');
    const code = url.searchParams.get('code');
    const error = url.searchParams.get('error');
    if (issuers.length > 1 || (issuers.length === 1 && issuers[0] !== issuer)) {
      settle({ error: { ok: false, reason: 'error' } });
    } else if (error === 'access_denied') {
      settle({ error: { ok: false, reason: 'cancelled' } });
    } else if (error || !code) {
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
    const callbackOrigin = `http://localhost:${port}`;
    const redirectUri = `${callbackOrigin}/`;
    const clientId = options.client.kind === 'registered' ? options.client.id : callbackOrigin;

    await options.openUrl(
      authorizeUrl(options.endpoints, { clientId, redirectUri, state, challenge })
    );

    const outcome = await callback;
    if ('error' in outcome) return outcome.error;
    const exchanged = await exchangeCode(options.endpoints, {
      clientId,
      code: outcome.code,
      verifier,
      redirectUri,
    });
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
  endpoints: OtariEndpoints,
  {
    clientId,
    code,
    verifier,
    redirectUri,
  }: { clientId: string; code: string; verifier: string; redirectUri: string }
): Promise<OtariOAuthResult> {
  try {
    const response = await otariFetch(
      endpoints.token,
      {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          client_id: clientId,
          code,
          code_verifier: verifier,
          redirect_uri: redirectUri,
        }).toString(),
      },
      REQUEST_TIMEOUT_MS
    );
    if (!response.ok) return { ok: false, reason: 'token' };
    const body = (await response.json()) as { access_token?: unknown; manage_url?: unknown };
    if (typeof body.access_token !== 'string' || body.access_token.length === 0)
      return { ok: false, reason: 'token' };
    return {
      ok: true,
      key: body.access_token,
      manageUrl: typeof body.manage_url === 'string' ? body.manage_url : null,
    };
  } catch {
    return { ok: false, reason: 'token' };
  }
}

/** RFC 7009: an unknown or already revoked key also succeeds. */
export async function revokeOtariKey(endpoints: OtariEndpoints, key: string): Promise<boolean> {
  try {
    const response = await otariFetch(
      endpoints.revoke,
      {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ token: key, token_type_hint: 'access_token' }).toString(),
      },
      REQUEST_TIMEOUT_MS
    );
    return response.ok;
  } catch {
    return false;
  }
}

/** A manage page is opened only on the server that issued the key. */
function sameOrigin(url: string | null, endpoints: OtariEndpoints): url is string {
  if (!url) return false;
  try {
    return new URL(url).origin === new URL(endpoints.api).origin;
  } catch {
    return false;
  }
}

/** `provider` is the provider Skink saved for this Otari, if any. */
export type OtariKeyInfo = { provider: string | null; revocable: boolean; manageable: boolean };
export type OtariDisconnect = 'revoked' | 'none' | 'failed';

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
  check: (address: string, clientId: string) => Promise<OtariServerCheck>;
  connect: (address: string, clientId: string) => Promise<OtariOAuthResult>;
  cancelConnect: () => Promise<void>;
  listModels: (address: string, key: string) => Promise<OtariModelList>;
  probeTools: (address: string, key: string, model: string) => Promise<OtariToolSupport>;
  saved: (address: string, key: string, provider: string) => Promise<void>;
  keyInfo: (address: string) => Promise<OtariKeyInfo>;
  openManage: (address: string) => Promise<boolean>;
  disconnect: (address: string) => Promise<OtariDisconnect>;
}

export const OTARI_IPC = {
  check: 'skink-otari:check',
  connect: 'skink-otari:connect',
  cancelConnect: 'skink-otari:cancel-connect',
  listModels: 'skink-otari:list-models',
  probeTools: 'skink-otari:probe-tools',
  saved: 'skink-otari:saved',
  keyInfo: 'skink-otari:key-info',
  openManage: 'skink-otari:open-manage',
  disconnect: 'skink-otari:disconnect',
} as const;

/**
 * Every handler re-parses the address it's given, so the renderer can only
 * reach an HTTPS server or one on this machine, and only Otari's endpoints.
 */
export function registerOtariIpc(
  ipcMain: IpcMain,
  openUrl: (url: string) => Promise<void>,
  keys: OtariKeyStore
): void {
  let pending: AbortController | null = null;
  // A key a sign-in issued waits here until the renderer has saved the
  // provider with it, so an abandoned sign-in never replaces a kept key.
  const issued = new Map<string, { key: string; manageUrl: string | null }>();

  async function resolveEndpoints(address: string): Promise<OtariEndpoints | null> {
    const parsed = parseOtariAddress(String(address));
    if (!parsed.ok) return null;
    if (parsed.prefix) return otariEndpoints(parsed.origin, parsed.prefix);
    const found = await detectOtari(parsed.origin, null);
    return found.status === 'found' ? otariEndpoints(parsed.origin, found.prefix) : null;
  }

  async function resolveApi(address: string): Promise<string | null> {
    return (await resolveEndpoints(address))?.api ?? null;
  }

  ipcMain.handle(
    OTARI_IPC.check,
    async (_event, address: string, clientId: string): Promise<OtariServerCheck> => {
      const parsed = parseOtariAddress(String(address));
      if (!parsed.ok) return { status: parsed.reason };
      const operator = otariOperator(parsed.origin);
      const found = await detectOtari(parsed.origin, parsed.prefix);
      if (found.status !== 'found')
        return { status: found.status, origin: parsed.origin, operator };
      const id = String(clientId ?? '').trim() || DEFAULT_OTARI_CLIENT_ID;
      const signIn = await otariSignIn(otariEndpoints(parsed.origin, found.prefix), id);
      return {
        status: 'found',
        origin: parsed.origin,
        prefix: found.prefix,
        operator,
        signIn: signIn !== 'none',
      };
    }
  );

  ipcMain.handle(OTARI_IPC.connect, async (_event, address: string, clientId: string) => {
    const parsed = parseOtariAddress(String(address));
    const id = String(clientId).trim();
    if (!parsed.ok || !id) return { ok: false, reason: 'error' } satisfies OtariOAuthResult;

    // Cancel must work from the moment Connect is pressed, including while
    // the server is still being checked, or the browser could open after it.
    pending?.abort();
    const controller = new AbortController();
    pending = controller;
    const cancelled = { ok: false, reason: 'cancelled' } satisfies OtariOAuthResult;
    try {
      const found = parsed.prefix
        ? { status: 'found' as const, prefix: parsed.prefix }
        : await detectOtari(parsed.origin, null);
      if (controller.signal.aborted) return cancelled;
      if (found.status !== 'found')
        return { ok: false, reason: 'error' } satisfies OtariOAuthResult;
      const endpoints = otariEndpoints(parsed.origin, found.prefix);
      const signIn = await otariSignIn(endpoints, id);
      if (controller.signal.aborted) return cancelled;
      if (signIn === 'none') return { ok: false, reason: 'error' } satisfies OtariOAuthResult;
      const result = await runOtariOAuth({
        endpoints,
        client: signIn === 'registered' ? { kind: 'registered', id } : { kind: 'open' },
        timeoutMs: OAUTH_TIMEOUT_MS,
        openUrl,
        signal: controller.signal,
      });
      if (result.ok) issued.set(endpoints.api, { key: result.key, manageUrl: result.manageUrl });
      return result;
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

  ipcMain.handle(
    OTARI_IPC.saved,
    async (_event, address: string, key: string, provider: string) => {
      const endpoints = await resolveEndpoints(String(address));
      if (!endpoints) return;
      const savedKey = String(key);
      const previous = keys.get(endpoints.api);
      const fresh = issued.get(endpoints.api);
      if (fresh?.key === savedKey) issued.delete(endpoints.api);
      keys.set(endpoints.api, {
        provider: String(provider),
        key: fresh?.key === savedKey ? fresh.key : null,
        manageUrl: fresh?.key === savedKey ? fresh.manageUrl : null,
      });
      // The replaced key is no longer used by anything Skink saved.
      if (previous?.key && previous.key !== savedKey) await revokeOtariKey(endpoints, previous.key);
    }
  );

  ipcMain.handle(OTARI_IPC.keyInfo, async (_event, address: string): Promise<OtariKeyInfo> => {
    const endpoints = await resolveEndpoints(String(address));
    const record = endpoints ? keys.get(endpoints.api) : undefined;
    return {
      provider: record?.provider ?? null,
      revocable: Boolean(record?.key),
      manageable: Boolean(record?.key && endpoints && sameOrigin(record.manageUrl, endpoints)),
    };
  });

  ipcMain.handle(OTARI_IPC.openManage, async (_event, address: string): Promise<boolean> => {
    const endpoints = await resolveEndpoints(String(address));
    const record = endpoints ? keys.get(endpoints.api) : undefined;
    if (!endpoints || !record?.key || !sameOrigin(record.manageUrl, endpoints)) return false;
    await openUrl(record.manageUrl);
    return true;
  });

  ipcMain.handle(
    OTARI_IPC.disconnect,
    async (_event, address: string): Promise<OtariDisconnect> => {
      const endpoints = await resolveEndpoints(String(address));
      const record = endpoints ? keys.get(endpoints.api) : undefined;
      if (!endpoints || !record) return 'none';
      if (record.key && !(await revokeOtariKey(endpoints, record.key))) return 'failed';
      keys.delete(endpoints.api);
      return record.key ? 'revoked' : 'none';
    }
  );
}
