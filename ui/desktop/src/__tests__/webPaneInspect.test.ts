import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  disposeInspect,
  forgetRefs,
  newInspectState,
  pointAt,
  snapshotPage,
} from '../webPaneInspect';

function target(nodes: unknown[]) {
  const sent: Array<{ method: string; params?: Record<string, unknown> }> = [];
  let attached = false;
  const failing = new Set<string>();
  const failure = { message: 'No node with given id found' };
  // Chromium refuses the overlay until the DOM agent is on, and the highlight
  // until the overlay is.
  const enabled = new Set<string>();
  return {
    sent,
    failing,
    failure,
    url: 'https://shop.example/books/ghost-squad',
    debugger: {
      isAttached: () => attached,
      attach: vi.fn(() => {
        attached = true;
      }),
      sendCommand: vi.fn(async (method: string, params?: Record<string, unknown>) => {
        sent.push({ method, params });
        if (failing.has(method)) throw new Error(failure.message);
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
    destroyed: false,
    isDestroyed() {
      return this.destroyed;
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

  it("reports Skink's own failure, not a stale ref, when pointing breaks unexpectedly", async () => {
    const page = target(NODES);
    const state = newInspectState();
    await snapshotPage(page, state, 10_000);
    page.failing.add('Overlay.highlightNode');
    page.failure.message = 'Internal error';
    expect(await pointAt(page, state, 'e1')).toEqual({
      ok: false,
      reason: 'failed',
      error: 'Internal error',
    });
  });

  it('still calls a ref stale when the pane closes while pointing, whatever the error says', async () => {
    const page = target(NODES);
    const state = newInspectState();
    await snapshotPage(page, state, 10_000);
    page.failing.add('Overlay.highlightNode');
    page.failure.message = 'Internal error';
    const original = page.debugger.sendCommand.getMockImplementation()!;
    page.debugger.sendCommand.mockImplementation(async (method, params) => {
      if (method === 'Overlay.highlightNode') page.destroyed = true;
      return original(method, params);
    });
    expect(await pointAt(page, state, 'e1')).toEqual({ ok: false, reason: 'stale' });
  });

  it("won't point on a different page than the snapshot was taken on", async () => {
    const page = target(NODES);
    const state = newInspectState();
    await snapshotPage(page, state, 10_000);
    page.url = 'https://shop.example/books/furia';
    expect(await pointAt(page, state, 'e1')).toEqual({ ok: false, reason: 'stale' });
  });
  it("never reuses a ref from an earlier snapshot, so an old ref can't name a new element", async () => {
    const page = target(NODES);
    const state = newInspectState();
    const first = await snapshotPage(page, state, 10_000);
    const second = await snapshotPage(page, state, 10_000);
    expect(first.outline).toContain('[ref=e1]');
    expect(second.outline).not.toContain('[ref=e1]');
    expect(await pointAt(page, state, 'e1')).toEqual({ ok: false, reason: 'stale' });
    expect(await pointAt(page, state, 'e2')).toEqual({ ok: true });
  });

  it('drops a snapshot when the page navigated while it was being read', async () => {
    const page = target(NODES);
    const state = newInspectState();
    const reading = snapshotPage(page, state, 10_000);
    forgetRefs(state);
    await expect(reading).rejects.toThrow(/changed/);
    expect(await pointAt(page, state, 'e1')).toEqual({ ok: false, reason: 'stale' });
  });

  it("won't point on a page from a different site than the one the user's setting was checked for", async () => {
    const page = target(NODES);
    const state = newInspectState();
    await snapshotPage(page, state, 10_000);
    expect(await pointAt(page, state, 'e1', 'https://other.example')).toEqual({
      ok: false,
      reason: 'stale',
    });
  });

  it('takes nothing down after the pane is gone', async () => {
    const page = target(NODES);
    const state = newInspectState();
    await snapshotPage(page, state, 10_000);
    await pointAt(page, state, 'e1');
    disposeInspect(state);
    page.destroyed = true;
    const sentBefore = page.sent.length;
    await vi.runAllTimersAsync();
    expect(page.sent.length).toBe(sentBefore);
  });
});
