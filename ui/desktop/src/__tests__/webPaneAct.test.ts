import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { actOn, describeRefs } from '../webPaneAct';
import { forgetRefs, newInspectState, snapshotPage } from '../webPaneInspect';

interface FakeNode {
  role: string;
  name: string;
  disabled?: boolean;
}

// A stand-in for Chromium's debugger that keeps its rules: the overlay needs
// the DOM agent first, and a node that's gone can't be described or clicked.
function chromium(nodes: Record<number, FakeNode>) {
  const sent: Array<{ method: string; params?: Record<string, unknown> }> = [];
  const enabled = new Set<string>();
  let attached = false;
  const live = { ...nodes };
  const axNodes = [
    {
      nodeId: 'root',
      role: { type: 'role', value: 'RootWebArea' },
      name: { type: 'computedString', value: 'Ghost Squad' },
      childIds: Object.keys(nodes).map((id) => `n${id}`),
    },
    ...Object.entries(nodes).map(([id, node]) => ({
      nodeId: `n${id}`,
      role: { type: 'role', value: node.role },
      name: { type: 'computedString', value: node.name },
      backendDOMNodeId: Number(id),
    })),
  ];
  const page = {
    sent,
    live,
    url: 'https://shop.example/books/ghost-squad',
    destroyed: false,
    debugger: {
      isAttached: () => attached,
      attach: () => {
        attached = true;
      },
      sendCommand: vi.fn(async (method: string, params: Record<string, unknown> = {}) => {
        sent.push({ method, params });
        if (method.endsWith('.enable')) {
          if (method === 'Overlay.enable' && !enabled.has('DOM')) {
            throw new Error('DOM should be enabled first');
          }
          enabled.add(method.split('.')[0]);
          return {};
        }
        if (method === 'Accessibility.getFullAXTree') return { nodes: axNodes };
        const id = params.backendNodeId as number | undefined;
        if (id !== undefined && !live[id]) throw new Error('No node with given id found');
        switch (method) {
          case 'Accessibility.getPartialAXTree': {
            const node = live[id!];
            return {
              nodes: [
                {
                  nodeId: `n${id}`,
                  role: { type: 'role', value: node.role },
                  name: { type: 'computedString', value: node.name },
                  properties: node.disabled
                    ? [{ name: 'disabled', value: { type: 'boolean', value: true } }]
                    : [],
                  backendDOMNodeId: id,
                },
              ],
            };
          }
          case 'Overlay.highlightNode':
            if (!enabled.has('Overlay')) throw new Error('Overlay must be enabled first');
            return {};
          case 'DOM.getContentQuads':
            return { quads: [[10, 20, 110, 20, 110, 60, 10, 60]] };
          default:
            return {};
        }
      }),
    },
    isDestroyed() {
      return this.destroyed;
    },
    getURL() {
      return this.url;
    },
    getTitle: () => 'Ghost Squad',
  };
  return page;
}

const SHOP = {
  42: { role: 'link', name: 'Hold for pickup' },
  43: { role: 'textbox', name: 'Name for the hold' },
  44: { role: 'button', name: 'Confirm', disabled: true },
};

async function settle<T>(promise: Promise<T>): Promise<T> {
  await vi.runAllTimersAsync();
  return promise;
}

function methods(page: ReturnType<typeof chromium>) {
  return page.sent.map((entry) => entry.method);
}

describe('acting on the page, in main', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("describes each ref by role and name, so the user approves what they'll see", async () => {
    const page = chromium(SHOP);
    const state = newInspectState();
    await snapshotPage(page, state, 10_000);
    expect(describeRefs(page, state, ['e1', 'e2', 'e9'])).toEqual([
      { role: 'link', name: 'Hold for pickup' },
      { role: 'textbox', name: 'Name for the hold' },
      null,
    ]);
    page.url = 'https://shop.example/books/furia';
    expect(describeRefs(page, state, ['e1'])).toEqual([null]);
  });

  it('clicks with real mouse input at the centre of the element, after showing it', async () => {
    const page = chromium(SHOP);
    const state = newInspectState();
    await snapshotPage(page, state, 10_000);
    const result = await settle(
      actOn(page, state, {
        ref: 'e1',
        do: 'click',
        expect: { role: 'link', name: 'Hold for pickup' },
      })
    );
    expect(result).toEqual({ ok: true });
    const order = methods(page);
    expect(order.indexOf('Overlay.highlightNode')).toBeLessThan(
      order.indexOf('Input.dispatchMouseEvent')
    );
    const mouse = page.sent.filter((entry) => entry.method === 'Input.dispatchMouseEvent');
    expect(mouse.map((entry) => entry.params?.type)).toEqual([
      'mouseMoved',
      'mousePressed',
      'mouseReleased',
    ]);
    expect(mouse[1].params).toMatchObject({ x: 60, y: 40, button: 'left', clickCount: 1 });
  });

  it('types by focusing the field, selecting what was there, and inserting the text', async () => {
    const page = chromium(SHOP);
    const state = newInspectState();
    await snapshotPage(page, state, 10_000);
    const result = await settle(
      actOn(page, state, {
        ref: 'e2',
        do: 'type',
        text: 'Mila',
        expect: { role: 'textbox', name: 'Name for the hold' },
      })
    );
    expect(result).toEqual({ ok: true });
    const order = methods(page);
    expect(order.indexOf('DOM.focus')).toBeLessThan(order.indexOf('Input.insertText'));
    expect(page.sent).toContainEqual({
      method: 'Input.insertText',
      params: { text: 'Mila' },
    });
    expect(
      page.sent.some(
        (entry) =>
          entry.method === 'Input.dispatchKeyEvent' &&
          (entry.params?.commands as string[] | undefined)?.includes('selectAll')
      )
    ).toBe(true);
  });

  it('skips, and never substitutes, when the approved target changed or is gone', async () => {
    const page = chromium(SHOP);
    const state = newInspectState();
    await snapshotPage(page, state, 10_000);
    page.live[42] = { role: 'button', name: 'Cancel order' };
    expect(
      await settle(
        actOn(page, state, {
          ref: 'e1',
          do: 'click',
          expect: { role: 'link', name: 'Hold for pickup' },
        })
      )
    ).toEqual({ ok: false, reason: 'changed' });
    delete page.live[43];
    expect(
      await settle(
        actOn(page, state, {
          ref: 'e2',
          do: 'type',
          text: 'Mila',
          expect: { role: 'textbox', name: 'Name for the hold' },
        })
      )
    ).toEqual({ ok: false, reason: 'stale' });
    expect(methods(page)).not.toContain('Input.dispatchMouseEvent');
    expect(methods(page)).not.toContain('Input.insertText');
  });

  it("won't click something disabled or type into something that isn't a field", async () => {
    const page = chromium(SHOP);
    const state = newInspectState();
    await snapshotPage(page, state, 10_000);
    expect(
      await settle(
        actOn(page, state, { ref: 'e3', do: 'click', expect: { role: 'button', name: 'Confirm' } })
      )
    ).toEqual({ ok: false, reason: 'disabled' });
    expect(
      await settle(
        actOn(page, state, {
          ref: 'e1',
          do: 'type',
          text: 'x',
          expect: { role: 'link', name: 'Hold for pickup' },
        })
      )
    ).toEqual({ ok: false, reason: 'not_text' });
  });

  it('stops if the page navigates while the action is being shown', async () => {
    const page = chromium(SHOP);
    const state = newInspectState();
    await snapshotPage(page, state, 10_000);
    const acting = actOn(page, state, {
      ref: 'e1',
      do: 'click',
      expect: { role: 'link', name: 'Hold for pickup' },
    });
    await Promise.resolve();
    await Promise.resolve();
    forgetRefs(state);
    expect(await settle(acting)).toEqual({ ok: false, reason: 'stale' });
    expect(methods(page)).not.toContain('Input.dispatchMouseEvent');
  });

  it("won't act on a page from a different site than the setting was checked for", async () => {
    const page = chromium(SHOP);
    const state = newInspectState();
    await snapshotPage(page, state, 10_000);
    expect(
      await settle(
        actOn(
          page,
          state,
          { ref: 'e1', do: 'click', expect: { role: 'link', name: 'Hold for pickup' } },
          'https://other.example'
        )
      )
    ).toEqual({ ok: false, reason: 'stale' });
  });
});
