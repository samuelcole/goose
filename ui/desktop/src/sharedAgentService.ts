import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { httpBaseFromAcpWebSocketUrl } from './acp/url';
import type { Settings } from './utils/settings';

/**
 * A connected or newly-started shared `goose serve` instance, as returned by
 * `distro/agent-service/index.mjs`'s `ensureAgentService`. Several Skink
 * windows (and, eventually, Firefox) can share one such instance instead of
 * each spawning its own private `goose serve`.
 */
export interface AgentServiceConnection {
  acpUrl: string;
  secret: string;
  certFingerprint: string;
  pid: number;
}

export type EnsureAgentService = (
  opts?: Record<string, unknown>
) => Promise<AgentServiceConnection>;

/**
 * Shaped like the `externalBackend` main.ts already builds from
 * `settings.externalGoosed` or `GOOSE_EXTERNAL_BACKEND`, so it flows through
 * the same `connectRemoteBackend` -> `gooseServeLeases.createExternal` path.
 */
export interface ExternalBackend {
  source: 'env' | 'settings' | 'shared-service';
  url: string;
  secret: string;
  certFingerprint?: string;
  workingDir?: string;
}

// A plain, checked-once-at-startup env var, matching this app's existing
// dev-only default-off switches (GOOSE_EXTERNAL_BACKEND, ENABLE_PLAYWRIGHT):
// presence (any truthy string) turns it on, absence leaves today's behavior
// untouched.
export const SHARED_AGENT_SERVICE_ENV_VAR = 'SKINK_USE_SHARED_AGENT_SERVICE';

export function isSharedAgentServiceEnabled(env: typeof process.env = process.env): boolean {
  return Boolean(env[SHARED_AGENT_SERVICE_ENV_VAR]);
}

/**
 * `distro/agent-service/index.mjs` lives outside this package and is never
 * bundled into the app (it's a dev-only workflow module, like the rest of
 * `distro/`), so it's resolved relative to the app's own directory at
 * runtime rather than imported statically. `appPath` is `app.getAppPath()`,
 * which is `ui/desktop` (the directory containing this package's
 * package.json) in dev.
 */
export function agentServiceModulePath(appPath: string): string {
  return path.join(appPath, '..', '..', 'distro', 'agent-service', 'index.mjs');
}

export async function loadEnsureAgentService(appPath: string): Promise<EnsureAgentService> {
  const moduleUrl = pathToFileURL(agentServiceModulePath(appPath)).href;
  const agentServiceModule = (await import(/* @vite-ignore */ moduleUrl)) as {
    ensureAgentService: EnsureAgentService;
  };
  return agentServiceModule.ensureAgentService;
}

function toExternalBackend(connection: AgentServiceConnection): ExternalBackend {
  return {
    source: 'shared-service',
    url: httpBaseFromAcpWebSocketUrl(connection.acpUrl),
    secret: connection.secret,
    certFingerprint: connection.certFingerprint,
  };
}

/**
 * Decides whether this launch should use the one shared agent-service
 * instance, and if so connects to it.
 *
 * Precedence (highest first): the existing `GOOSE_EXTERNAL_BACKEND` env
 * override, then an explicitly configured `settings.externalGoosed`, then
 * this dev flag. Callers are expected to have already checked those first
 * (main.ts only reaches this when `getActiveExternalBackend` returned
 * null); `settings.externalGoosed?.enabled` is checked again here too, so a
 * user who has turned that setting on but not yet filled in its URL isn't
 * silently overridden by the shared service.
 */
export async function resolveSharedAgentServiceBackend(
  settings: Pick<Settings, 'externalGoosed'>,
  deps: {
    ensureAgentService: EnsureAgentService;
    env?: typeof process.env;
    goosePathRoot?: string;
    path?: string;
  }
): Promise<ExternalBackend | null> {
  if (!isSharedAgentServiceEnabled(deps.env)) {
    return null;
  }
  if (settings.externalGoosed?.enabled) {
    return null;
  }

  // Only used when this call starts the service: an already-running one keeps
  // the data root and PATH it was started with.
  const connection = await deps.ensureAgentService({
    ...(deps.goosePathRoot ? { goosePathRoot: deps.goosePathRoot } : {}),
    ...(deps.path ? { env: { PATH: deps.path } } : {}),
  });
  return toExternalBackend(connection);
}
