import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GitHubUpdater } from './githubUpdater';
import { skinkUpdateFeed } from '../skinkUpdateFeed';

vi.mock('electron', () => ({ app: { getVersion: () => '1.61.0-nightly.202612102300' } }));
vi.mock('./logger', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

const nightlyApi = 'https://api.github.com/repos/samuelcole/goose/releases/tags/nightly';
const requirementsUrl = 'https://example.invalid/mac-update-requirements.json';
const zipUrl = 'https://example.invalid/Skink.zip';

const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!;
const originalArch = Object.getOwnPropertyDescriptor(process, 'arch')!;
const originalSystemVersion = Object.getOwnPropertyDescriptor(process, 'getSystemVersion');

function mockNightly(version: string) {
  const fetchMock = vi.fn(async (url: string) => {
    if (url === nightlyApi) {
      return new Response(
        JSON.stringify({
          tag_name: 'nightly',
          name: version,
          html_url: 'https://github.com/samuelcole/goose/releases/tag/nightly',
          published_at: '2026-12-11T23:00:00Z',
          assets: [
            {
              name: 'mac-update-requirements.json',
              browser_download_url: requirementsUrl,
              size: 1,
            },
            { name: 'Skink.zip', browser_download_url: zipUrl, size: 1 },
          ],
        })
      );
    }
    if (url === requirementsUrl) {
      return new Response(JSON.stringify({ version, minimumMacOSVersion: '13.0.0' }));
    }
    throw new Error(`Unexpected request: ${url}`);
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

describe('Skink update feed', () => {
  beforeEach(() => {
    Object.defineProperty(process, 'platform', { value: 'darwin' });
    Object.defineProperty(process, 'arch', { value: 'arm64' });
    Object.defineProperty(process, 'getSystemVersion', {
      value: () => '15.0.0',
      configurable: true,
    });
  });

  afterEach(() => {
    Object.defineProperty(process, 'platform', originalPlatform);
    Object.defineProperty(process, 'arch', originalArch);
    if (originalSystemVersion) {
      Object.defineProperty(process, 'getSystemVersion', originalSystemVersion);
    } else {
      Reflect.deleteProperty(process, 'getSystemVersion');
    }
    vi.unstubAllGlobals();
  });

  it('reads the fork nightly, never upstream goose', async () => {
    const fetchMock = mockNightly('1.61.0-nightly.202612112300');
    await new GitHubUpdater().checkForUpdates();
    const urls = fetchMock.mock.calls.map(([url]) => url);
    expect(urls[0]).toBe(nightlyApi);
    expect(urls.some((url) => url.includes('aaif-goose'))).toBe(false);
  });

  it('offers a newer nightly, taking its version from the release name', async () => {
    mockNightly('1.61.0-nightly.202612112300');
    const result = await new GitHubUpdater().checkForUpdates();
    expect(result).toMatchObject({
      updateAvailable: true,
      latestVersion: '1.61.0-nightly.202612112300',
      downloadUrl: zipUrl,
    });
  });

  it('does not offer the nightly the app is already running', async () => {
    mockNightly('1.61.0-nightly.202612102300');
    const result = await new GitHubUpdater().checkForUpdates();
    expect(result).toEqual({
      updateAvailable: false,
      latestVersion: '1.61.0-nightly.202612102300',
    });
  });

  it('points the native updater at the nightly release, not upstream', () => {
    expect(skinkUpdateFeed.nativeFeedUrl).toBe(
      'https://github.com/samuelcole/goose/releases/download/nightly'
    );
  });
});
