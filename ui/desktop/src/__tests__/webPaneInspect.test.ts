import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { forgetRefs, newInspectState, pointAt, snapshotPage } from '../webPaneInspect';

function target(nodes: unknown[]) {
  const sent: Array<{ method: string; params?: Record<string, unknown> }> = [];
  let attached = false;
  const failing = new Set<string>();
  // Chromium refuses the overlay until the DOM agent is on, and the highlight
  // until the overlay is.
  const enabled = new Set<string>();
  return {
    sent,
    failing,
    url: 'https://shop.example/books/ghost-squad',
    debugger: {
      isAttached: () => attached,
      attach: vi.fn(() => {
        attached = true;
      }),
      sendCommand: vi.fn(async (method: string, params?: Record<string, unknown>) => {
        sent.push({ method, params });
        if (failing.has(method)) throw new Error('No node with given id found');
        if (method === 'Overlay.enable' && !enabled.has('DOM')) {
          throw new Error('DOM should be enabled first');
        }
        if (method === 'Overlay.highlightNode' && !enabled.has('Overlay')) {
          throw new Error('Overlay must be enabled before a tool can be shown');
        }
        if (method.endsWith('.enable')) enabled.add(method.split('.')[0]);
        if (method === 'Accessibility.getFullAXTree') return { nodes };
        return {};
      }),
    },
    getURL() {
      return this.url;
    },
    getTitle: () => 'Ghost Squad',
  };
}

const NODES = [
  {
    nodeId: '1',
    role: { type: 'role', value: 'RootWebArea' },
    name: { type: 'computedString', value: 'Ghost Squad' },
    childIds: ['2'],
  },
  {
    nodeId: '2',
    role: { type: 'role', value: 'button' },
    name: { type: 'computedString', value: 'Hold for pickup' },
    backendDOMNodeId: 42,
  },
];

describe('reading the tree and pointing, in main', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("attaches Chromium's debugger once and returns the outline with the page it came from", async () => {
    const page = target(NODES);
    const state = newInspectState();
    const snapshot = await snapshotPage(page, state, 10_000);
    await snapshotPage(page, state, 10_000);
    expect(page.debugger.attach).toHaveBeenCalledTimes(1);
    expect(snapshot).toEqual({
      url: 'https://shop.example/books/ghost-squad',
      title: 'Ghost Squad',
      outline: '- document "Ghost Squad"\n  - button "Hold for pickup" [ref=e1]',
      truncated: false,
    });
  });

  it('scrolls to the element and highlights it with the overlay, then takes the highlight down', async () => {
    const page = target(NODES);
    const state = newInspectState();
    await snapshotPage(page, state, 10_000);
    expect(await pointAt(page, state, 'e1')).toEqual({ ok: true });
    expect(page.sent).toContainEqual({
      method: 'DOM.scrollIntoViewIfNeeded',
      params: { backendNodeId: 42 },
    });
    expect(page.sent).toContainEqual(
      expect.objectContaining({
        method: 'Overlay.highlightNode',
        params: expect.objectContaining({ backendNodeId: 42 }),
      })
    );
    await vi.runAllTimersAsync();
    expect(page.sent.at(-1)).toEqual({ method: 'Overlay.hideHighlight', params: undefined });
  });

  it('says a ref is stale after navigation, when unknown, or when the element is gone', async () => {
    const page = target(NODES);
    const state = newInspectState();
    expect(await pointAt(page, state, 'e1')).toEqual({ ok: false, reason: 'stale' });
    await snapshotPage(page, state, 10_000);
    page.failing.add('DOM.scrollIntoViewIfNeeded');
    expect(await pointAt(page, state, 'e1')).toEqual({ ok: false, reason: 'stale' });
    page.failing.clear();
    forgetRefs(state);
    expect(await pointAt(page, state, 'e1')).toEqual({ ok: false, reason: 'stale' });
  });

  it("won't point on a different page than the snapshot was taken on", async () => {
    const page = target(NODES);
    const state = newInspectState();
    await snapshotPage(page, state, 10_000);
    page.url = 'https://shop.example/books/furia';
    expect(await pointAt(page, state, 'e1')).toEqual({ ok: false, reason: 'stale' });
  });
});
