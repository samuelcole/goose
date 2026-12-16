import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { connectRemoteBackend, type RemoteBackendParams } from './remoteBackends';
import { GooseServeLeaseRegistry } from './gooseServeLeaseRegistry';
import {
  SHARED_AGENT_SERVICE_ENV_VAR,
  agentServiceModulePath,
  isSharedAgentServiceEnabled,
  loadEnsureAgentService,
  resolveSharedAgentServiceBackend,
  type AgentServiceConnection,
  type EnsureAgentService,
} from './sharedAgentService';
import type { Settings } from './utils/settings';

type HopRequest = NonNullable<RemoteBackendParams['request']>;

const respond = (status: number) => ({
  status,
  statusText: '',
  header: () => null,
  location: null,
});

const externalGoosedOff: Pick<Settings, 'externalGoosed'> = {
  externalGoosed: { enabled: false, url: '', secret: '' },
};

const externalGoosedOn: Pick<Settings, 'externalGoosed'> = {
  externalGoosed: { enabled: true, url: 'https://someone-elses-goose.example', secret: 's' },
};

// Vitest's module runner resolves a dynamic `import()` of an absolute path
// through Vite's dev-server filesystem allow-list, which is anchored at the
// `ui/` pnpm workspace root and refuses anything above it -- including the
// real repo root where `distro/agent-service/` lives. That's a test-tooling
// boundary, not a production one: the built app runs main.cjs as plain
// Node, with no such sandbox. So this scratch tree for exercising the real
// dynamic import lives under `ui/desktop` itself (within the allow-list),
// not under the OS temp dir (confirmed to fail the same way, see the
// worktree's red-run evidence).
const tempDirs: string[] = [];
function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(__dirname, '..', '.tmp-shared-agent-service-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  delete process.env[SHARED_AGENT_SERVICE_ENV_VAR];
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('isSharedAgentServiceEnabled', () => {
  it('is off when the env var is unset, matching this app default-off idiom', () => {
    expect(isSharedAgentServiceEnabled({})).toBe(false);
  });

  it('is on for any truthy value, like GOOSE_EXTERNAL_BACKEND and ENABLE_PLAYWRIGHT', () => {
    expect(isSharedAgentServiceEnabled({ [SHARED_AGENT_SERVICE_ENV_VAR]: '1' })).toBe(true);
    expect(isSharedAgentServiceEnabled({ [SHARED_AGENT_SERVICE_ENV_VAR]: 'true' })).toBe(true);
  });

  it('defaults to the real process.env', () => {
    expect(isSharedAgentServiceEnabled()).toBe(false);
    process.env[SHARED_AGENT_SERVICE_ENV_VAR] = '1';
    expect(isSharedAgentServiceEnabled()).toBe(true);
  });
});

describe('resolveSharedAgentServiceBackend', () => {
  const connection: AgentServiceConnection = {
    acpUrl: 'wss://127.0.0.1:9321/acp?token=shared-secret',
    secret: 'shared-secret',
    certFingerprint: 'AA:BB:CC',
    pid: 4242,
  };

  it('does nothing when the flag is off, whatever settings say', async () => {
    const ensureAgentService = vi.fn<EnsureAgentService>();

    const result = await resolveSharedAgentServiceBackend(externalGoosedOff, {
      ensureAgentService,
      env: {},
    });

    expect(result).toBeNull();
    expect(ensureAgentService).not.toHaveBeenCalled();
  });

  it('connects to the shared service and maps it onto the external-backend shape', async () => {
    const ensureAgentService = vi.fn<EnsureAgentService>().mockResolvedValue(connection);

    const result = await resolveSharedAgentServiceBackend(externalGoosedOff, {
      ensureAgentService,
      env: { [SHARED_AGENT_SERVICE_ENV_VAR]: '1' },
    });

    expect(ensureAgentService).toHaveBeenCalledTimes(1);
    expect(result).toEqual({
      source: 'shared-service',
      url: 'https://127.0.0.1:9321',
      secret: 'shared-secret',
      certFingerprint: 'AA:BB:CC',
    });
  });

  it("starts the service on the app's own goose data root and login-shell PATH", async () => {
    const ensureAgentService = vi.fn<EnsureAgentService>().mockResolvedValue(connection);

    await resolveSharedAgentServiceBackend(externalGoosedOff, {
      ensureAgentService,
      env: { [SHARED_AGENT_SERVICE_ENV_VAR]: '1' },
      goosePathRoot: '/Users/someone/Library/Application Support/Skink/goose',
      path: '/login/bin:/usr/bin',
    });

    expect(ensureAgentService).toHaveBeenCalledWith({
      goosePathRoot: '/Users/someone/Library/Application Support/Skink/goose',
      env: { PATH: '/login/bin:/usr/bin' },
    });
  });

  it('defers to an explicitly configured settings.externalGoosed, even with the flag on', async () => {
    const ensureAgentService = vi.fn<EnsureAgentService>().mockResolvedValue(connection);

    const result = await resolveSharedAgentServiceBackend(externalGoosedOn, {
      ensureAgentService,
      env: { [SHARED_AGENT_SERVICE_ENV_VAR]: '1' },
    });

    expect(result).toBeNull();
    expect(ensureAgentService).not.toHaveBeenCalled();
  });

  it('propagates a rejection from ensureAgentService instead of swallowing it', async () => {
    const ensureAgentService = vi
      .fn<EnsureAgentService>()
      .mockRejectedValue(new Error('agent-service port is already in use'));

    await expect(
      resolveSharedAgentServiceBackend(externalGoosedOff, {
        ensureAgentService,
        env: { [SHARED_AGENT_SERVICE_ENV_VAR]: '1' },
      })
    ).rejects.toThrow('agent-service port is already in use');
  });
});

describe('loadEnsureAgentService', () => {
  it('resolves the module path relative to the app directory (ui/desktop -> repo root/distro)', () => {
    const appPath = '/repo/ui/desktop';
    expect(agentServiceModulePath(appPath)).toBe(
      path.join('/repo', 'distro', 'agent-service', 'index.mjs')
    );
  });

  it('dynamically imports the real module at that resolved path', async () => {
    const repoRoot = makeTempDir();
    const appPath = path.join(repoRoot, 'ui', 'desktop');
    fs.mkdirSync(appPath, { recursive: true });
    const agentServiceDir = path.join(repoRoot, 'distro', 'agent-service');
    fs.mkdirSync(agentServiceDir, { recursive: true });
    fs.writeFileSync(
      path.join(agentServiceDir, 'index.mjs'),
      [
        'export async function ensureAgentService() {',
        '  return {',
        "    acpUrl: 'wss://127.0.0.1:9999/acp?token=from-real-module',",
        "    secret: 'from-real-module',",
        "    certFingerprint: 'DE:AD:BE:EF',",
        '    pid: 1,',
        '  };',
        '}',
        '',
      ].join('\n')
    );

    const ensureAgentService = await loadEnsureAgentService(appPath);
    const connection = await ensureAgentService();

    expect(connection).toEqual({
      acpUrl: 'wss://127.0.0.1:9999/acp?token=from-real-module',
      secret: 'from-real-module',
      certFingerprint: 'DE:AD:BE:EF',
      pid: 1,
    });
  });
});

describe('wiring the resolved shared-service backend through the existing machinery', () => {
  it('connects via connectRemoteBackend and registers an external lease, like any other external backend', async () => {
    const ensureAgentService = vi.fn<EnsureAgentService>().mockResolvedValue({
      acpUrl: 'wss://127.0.0.1:9321/acp?token=shared-secret',
      secret: 'shared-secret',
      certFingerprint: 'AA:BB:CC',
      pid: 4242,
    });

    const externalBackend = await resolveSharedAgentServiceBackend(externalGoosedOff, {
      ensureAgentService,
      env: { [SHARED_AGENT_SERVICE_ENV_VAR]: '1' },
    });
    expect(externalBackend).not.toBeNull();
    if (!externalBackend) {
      throw new Error('expected a resolved backend');
    }

    const request = vi.fn<HopRequest>(async (url) => {
      if (url === 'https://127.0.0.1:9321/status') {
        return respond(200);
      }
      if (url === 'https://127.0.0.1:9321/acp') {
        return respond(406);
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    const check = await connectRemoteBackend({
      baseUrl: externalBackend.url,
      serverSecret: externalBackend.secret,
      request,
    });

    expect(check.ok).toBe(true);
    expect(check.acpUrl).toBe('wss://127.0.0.1:9321/acp?token=shared-secret');

    const leases = new GooseServeLeaseRegistry({ info: vi.fn(), error: vi.fn() });
    const cleanup = vi.fn(async () => undefined);
    const lease = leases.createExternal(check.acpUrl as string, externalBackend.secret, cleanup);
    leases.attachWindow(1, lease);

    expect(leases.getAcpConnectionInfo(1)).toEqual({
      acpUrl: 'wss://127.0.0.1:9321/acp?token=shared-secret',
      isManagedBackend: false,
    });
    expect(leases.getSecretKey(1)).toBe('shared-secret');

    await leases.releaseWindow(1);
    expect(cleanup).toHaveBeenCalledTimes(1);
  });
});
