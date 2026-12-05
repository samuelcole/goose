import { describe, expect, it, vi } from 'vitest';
import { fetchAgentGuide, MAX_GUIDE_BYTES } from '../agentGuideMain';

function response(body: string, init: { status?: number; type?: string } = {}) {
  return new Response(body, {
    status: init.status ?? 200,
    headers: { 'content-type': init.type ?? 'application/json' },
  });
}

describe('fetchAgentGuide', () => {
  it("asks only the site's own well-known address, without cookies or following redirects", async () => {
    const fetchImpl = vi.fn(async () => response('{"version":1}'));
    expect(await fetchAgentGuide('https://shop.example', fetchImpl)).toBe('{"version":1}');
    expect(fetchImpl).toHaveBeenCalledWith(
      'https://shop.example/.well-known/agent-guide.json',
      expect.objectContaining({ credentials: 'omit', redirect: 'error' })
    );
  });

  it('gives up on anything that is not a small JSON answer from an http(s) site', async () => {
    const ok = vi.fn(async () => response('{}'));
    expect(await fetchAgentGuide('file://', ok)).toBeNull();
    expect(await fetchAgentGuide('https://shop.example/some/page', ok)).toBeNull();
    expect(ok).not.toHaveBeenCalled();

    expect(
      await fetchAgentGuide('https://a.example', async () => response('', { status: 404 }))
    ).toBeNull();
    expect(
      await fetchAgentGuide('https://a.example', async () =>
        response('<html>', { type: 'text/html' })
      )
    ).toBeNull();
    expect(
      await fetchAgentGuide('https://a.example', async () =>
        response('x'.repeat(MAX_GUIDE_BYTES + 1))
      )
    ).toBeNull();
    const huge = vi.fn(
      async () =>
        new Response(
          new ReadableStream({
            pull(controller) {
              controller.enqueue(new Uint8Array(16 * 1024).fill(32));
            },
          }),
          { headers: { 'content-type': 'application/json' } }
        )
    );
    expect(await fetchAgentGuide('https://a.example', huge)).toBeNull();
    expect(
      await fetchAgentGuide('https://a.example', async () => {
        throw new Error('offline');
      })
    ).toBeNull();
  });
});
