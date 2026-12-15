import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  actOn,
  asActRequest,
  clickAlwaysAsks,
  describeRefs,
  selectFieldContents,
} from '../webPaneAct';
import { forgetRefs, newInspectState, snapshotPage } from '../webPaneInspect';

interface FakeNode {
  role: string;
  name: string;
  disabled?: boolean;
  editable?: boolean;
  clickAlwaysAsks?: 'form' | 'sensitive';
}

// A stand-in for Chromium's debugger that keeps its rules: the overlay needs
// the DOM agent first, and a node that's gone can't be described or clicked.
function chromium(nodes: Record<number, FakeNode>) {
  const sent: Array<{ method: string; params?: Record<string, unknown> }> = [];
  const enabled = new Set<string>();
  let attached = false;
  const live = { ...nodes };
  let lastQuadsFor: number | undefined;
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
    // What's under the click point; by default the element itself.
    hitAt: undefined as number | undefined,
    // How far the page is scrolled. Quads are in viewport coordinates, but
    // DOM.getNodeForLocation takes document ones, as in Chromium.
    scroll: { x: 0, y: 0 },
    stealFocus: false,
    // While the field was selected: the page went away, its script threw, or
    // it had nothing to select with.
    selectFails: undefined as undefined | 'gone' | 'threw' | 'unselected',
    focused: undefined as number | undefined,
    renameDuringWait: undefined as { id: number; node: FakeNode } | undefined,
    // A command that throws: Skink's own fault, or the page going away under it.
    breaks: undefined as undefined | { method: string; message: string; closesPage?: boolean },
    url: 'https://shop.example/books/ghost-squad',
    destroyed: false,
    debugger: {
      isAttached: () => attached,
      attach: () => {
        attached = true;
      },
      sendCommand: vi.fn(async (method: string, params: Record<string, unknown> = {}) => {
        sent.push({ method, params });
        if (page.breaks?.method === method) {
          if (page.breaks.closesPage) page.destroyed = true;
          throw new Error(page.breaks.message);
        }
        if (method.endsWith('.enable')) {
          if (method === 'Overlay.enable' && !enabled.has('DOM')) {
            throw new Error('DOM should be enabled first');
          }
          enabled.add(method.split('.')[0]);
          return {};
        }
        if (method === 'Accessibility.getFullAXTree') return { nodes: axNodes };
        if (String(params.functionDeclaration).includes('selectFieldContents')) {
          if (page.selectFails === 'gone') throw new Error('Execution context was destroyed');
          // CDP resolves, not rejects, when the function throws in the page.
          if (page.selectFails === 'threw') {
            return { result: { type: 'object', subtype: 'error' }, exceptionDetails: {} };
          }
          return { result: { type: 'boolean', value: page.selectFails !== 'unselected' } };
        }
        if (method === 'Runtime.callFunctionOn' && !params.arguments) {
          const self = Number(String(params.objectId).replace('obj-', ''));
          if (!live[self]) throw new Error('No node with given id found');
          return { result: { value: live[self].clickAlwaysAsks ?? false } };
        }
        if (method === 'Runtime.callFunctionOn') {
          const self = Number(String(params.objectId).replace('obj-', ''));
          const hit = Number(
            String((params.arguments as Array<{ objectId: string }>)[0].objectId).replace(
              'obj-',
              ''
            )
          );
          return { result: { value: self === hit } };
        }
        if (method === 'Page.getLayoutMetrics') {
          return { cssVisualViewport: { pageX: page.scroll.x, pageY: page.scroll.y } };
        }
        if (method === 'DOM.getNodeForLocation') {
          const x = (params.x as number) - page.scroll.x;
          const y = (params.y as number) - page.scroll.y;
          if (x < 10 || x > 110 || y < 20 || y > 60) {
            throw new Error('No node found at given location');
          }
          return { backendNodeId: page.hitAt ?? lastQuadsFor };
        }
        const id = params.backendNodeId as number | undefined;
        if (method === 'DOM.getContentQuads') lastQuadsFor = id;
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
                  properties: [
                    ...(node.disabled
                      ? [{ name: 'disabled', value: { type: 'boolean', value: true } }]
                      : []),
                    ...(node.editable
                      ? [{ name: 'editable', value: { type: 'token', value: 'plaintext' } }]
                      : []),
                    ...(page.focused === id
                      ? [{ name: 'focused', value: { type: 'boolean', value: true } }]
                      : []),
                  ],
                  backendDOMNodeId: id,
                },
              ],
            };
          }
          case 'Overlay.highlightNode':
            if (!enabled.has('Overlay')) throw new Error('Overlay must be enabled first');
            if (page.renameDuringWait) live[page.renameDuringWait.id] = page.renameDuringWait.node;
            return {};
          case 'DOM.focus':
            page.focused = page.stealFocus ? -1 : id;
            return {};
          case 'DOM.resolveNode':
            return { object: { objectId: `obj-${id}` } };
          case 'DOM.getContentQuads':
            return { quads: [[10, 20, 110, 20, 110, 60, 10, 60]] };
          case 'DOM.getNodeForLocation':
            return { backendNodeId: page.hitAt ?? lastQuadsFor };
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
    // Whether the pane's own page has the keyboard. Chromium drops typed
    // text on a page that doesn't, so the field never changes.
    hasKeyboard: false,
    id: 7,
    hostWebContents: {
      // The app's window, where the pane is a <webview> holding the page.
      executeJavaScript: async (code: string) => {
        if (code.includes('getWebContentsId() === 7')) {
          sent.push({ method: 'pane.focus' });
          page.hasKeyboard = true;
        } else if (code.includes('ReturnFocus')) {
          sent.push({ method: 'host.focus' });
          page.hasKeyboard = false;
        }
        return true;
      },
    },
  };
  return page;
}

const SHOP: Record<number, FakeNode> = {
  42: { role: 'link', name: 'Hold for pickup' },
  43: { role: 'textbox', name: 'Name for the hold', editable: true },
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
    expect(await describeRefs(page, state, ['e1', 'e2', 'e9'])).toEqual([
      { role: 'link', name: 'Hold for pickup', clickAlwaysAsks: false, enterAlwaysAsks: false },
      {
        role: 'textbox',
        name: 'Name for the hold',
        clickAlwaysAsks: false,
        enterAlwaysAsks: false,
      },
      null,
    ]);
    page.url = 'https://shop.example/books/furia';
    expect(await describeRefs(page, state, ['e1'])).toEqual([null]);
  });

  it("asks the page itself whether, and why, a click always asks, and asks the user, unchecked, when the page can't say", async () => {
    const page = chromium({
      42: { role: 'button', name: 'Weiter', clickAlwaysAsks: 'form' },
      43: { role: 'link', name: 'Hilfe' },
    });
    const state = newInspectState();
    await snapshotPage(page, state, 10_000);
    expect(await describeRefs(page, state, ['e1', 'e2'])).toEqual([
      { role: 'button', name: 'Weiter', clickAlwaysAsks: 'form', enterAlwaysAsks: 'form' },
      { role: 'link', name: 'Hilfe', clickAlwaysAsks: false, enterAlwaysAsks: false },
    ]);
    const call = page.sent.find((entry) => entry.method === 'Runtime.callFunctionOn');
    expect(call?.params?.functionDeclaration).toBe(clickAlwaysAsks.toString());

    delete page.live[43];
    expect(await describeRefs(page, state, ['e2'])).toEqual([
      { role: 'link', name: 'Hilfe', clickAlwaysAsks: 'unchecked', enterAlwaysAsks: 'unchecked' },
    ]);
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
        approved: true,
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

  it("gives the pane's page the keyboard while it types, then hands it back to the chat", async () => {
    const page = chromium(SHOP);
    const state = newInspectState();
    await snapshotPage(page, state, 10_000);
    const result = await settle(
      actOn(page, state, {
        ref: 'e2',
        do: 'type',
        text: 'Mila',
        expect: { role: 'textbox', name: 'Name for the hold' },
        approved: true,
      })
    );
    expect(result).toEqual({ ok: true });
    const order = methods(page);
    expect(order.indexOf('pane.focus')).toBeGreaterThan(-1);
    expect(order.indexOf('pane.focus')).toBeLessThan(order.indexOf('Input.insertText'));
    expect(order.indexOf('host.focus')).toBeGreaterThan(order.indexOf('Input.insertText'));
  });

  it("asks the app's window to focus the pane itself, since the page can't tell it lacks the keyboard", async () => {
    const page = chromium(SHOP);
    const state = newInspectState();
    await snapshotPage(page, state, 10_000);
    const scripts: string[] = [];
    const run = page.hostWebContents.executeJavaScript;
    page.hostWebContents.executeJavaScript = async (code: string) => {
      scripts.push(code);
      return run(code);
    };
    await settle(
      actOn(page, state, {
        ref: 'e2',
        do: 'type',
        text: 'Mila',
        expect: { role: 'textbox', name: 'Name for the hold' },
        approved: true,
      })
    );
    expect(scripts[0]).toContain('getWebContentsId() === 7');
    expect(scripts[0]).toContain('pane.focus()');
    // What had the keyboard gets it back, unless it was the pane itself.
    expect(scripts[0]).toContain('document.activeElement === pane ? undefined');
    expect(scripts[1]).toContain('el.focus()');
    // Kept per pane, so two panes typing at once each hand back their own.
    expect(scripts[0]).toContain('__skinkReturnFocus[7]');
    expect(scripts[1]).toContain('__skinkReturnFocus[7]');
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
        approved: true,
      })
    );
    expect(result).toEqual({ ok: true });
    const order = methods(page);
    expect(order.indexOf('DOM.focus')).toBeLessThan(order.indexOf('Input.insertText'));
    expect(page.sent).toContainEqual({
      method: 'Input.insertText',
      params: { text: 'Mila' },
    });
    // Selected inside the page: a Select All key event also reaches the app's
    // window, whose Edit menu then selects everything in the chat.
    expect(order).not.toContain('Input.dispatchKeyEvent');
    const select = page.sent.findIndex(
      (entry) =>
        entry.method === 'Runtime.callFunctionOn' &&
        entry.params?.functionDeclaration === selectFieldContents.toString()
    );
    expect(select).toBeGreaterThan(order.indexOf('DOM.focus'));
    expect(select).toBeLessThan(order.indexOf('Input.insertText'));
    expect(page.sent[select].params?.objectId).toBe('obj-43');
  });

  it('presses a key with real trusted input, after focusing the element and borrowing the keyboard', async () => {
    const page = chromium(SHOP);
    const state = newInspectState();
    await snapshotPage(page, state, 10_000);
    const result = await settle(
      actOn(page, state, {
        ref: 'e2',
        do: 'press',
        key: 'Enter',
        expect: { role: 'textbox', name: 'Name for the hold' },
        approved: true,
      })
    );
    expect(result).toEqual({ ok: true });
    const order = methods(page);
    expect(order.indexOf('pane.focus')).toBeGreaterThan(-1);
    expect(order.indexOf('pane.focus')).toBeLessThan(order.indexOf('DOM.focus'));
    expect(order.indexOf('DOM.focus')).toBeLessThan(order.indexOf('Input.dispatchKeyEvent'));
    expect(order.indexOf('host.focus')).toBeGreaterThan(
      order.lastIndexOf('Input.dispatchKeyEvent')
    );
    const keyEvents = page.sent.filter((entry) => entry.method === 'Input.dispatchKeyEvent');
    expect(keyEvents.map((entry) => entry.params?.type)).toEqual(['keyDown', 'keyUp']);
    expect(keyEvents[0].params).toMatchObject({ key: 'Enter', code: 'Enter' });
    // Never a modifier, and never text typed from the user's memory.
    expect(keyEvents[0].params?.modifiers).toBeFalsy();
  });

  it("won't press a key on something disabled, same as a click", async () => {
    const page = chromium(SHOP);
    const state = newInspectState();
    await snapshotPage(page, state, 10_000);
    expect(
      await settle(
        actOn(page, state, {
          ref: 'e3',
          do: 'press',
          key: 'Enter',
          expect: { role: 'button', name: 'Confirm' },
          approved: true,
        })
      )
    ).toEqual({ ok: false, reason: 'disabled' });
    expect(methods(page)).not.toContain('Input.dispatchKeyEvent');
  });

  it('asks when pressing Enter on a field whose form now always asks, like a click on its submit button', async () => {
    const page = chromium({ 43: { role: 'textbox', name: 'Name for the hold', editable: true } });
    const state = newInspectState();
    await snapshotPage(page, state, 10_000);
    page.live[43] = {
      role: 'textbox',
      name: 'Name for the hold',
      editable: true,
      clickAlwaysAsks: 'form',
    };
    const request = {
      ref: 'e1',
      do: 'press' as const,
      key: 'Enter' as const,
      expect: { role: 'textbox', name: 'Name for the hold' },
      approved: false,
    };
    expect(await settle(actOn(page, state, request))).toEqual({ ok: false, reason: 'now_asks' });
    expect(methods(page)).not.toContain('Input.dispatchKeyEvent');
    expect(await settle(actOn(page, state, { ...request, approved: true }))).toEqual({ ok: true });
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
          approved: true,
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
          approved: true,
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
        actOn(page, state, {
          ref: 'e3',
          do: 'click',
          expect: { role: 'button', name: 'Confirm' },
          approved: true,
        })
      )
    ).toEqual({ ok: false, reason: 'disabled' });
    expect(
      await settle(
        actOn(page, state, {
          ref: 'e1',
          do: 'type',
          text: 'x',
          expect: { role: 'link', name: 'Hold for pickup' },
          approved: true,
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
      approved: true,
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
          {
            ref: 'e1',
            do: 'click',
            expect: { role: 'link', name: 'Hold for pickup' },
            approved: true,
          },
          'https://other.example'
        )
      )
    ).toEqual({ ok: false, reason: 'stale' });
  });

  it('checks the element again right before acting, after showing it', async () => {
    const page = chromium(SHOP);
    const state = newInspectState();
    await snapshotPage(page, state, 10_000);
    page.renameDuringWait = { id: 42, node: { role: 'link', name: 'Delete all posts' } };
    expect(
      await settle(
        actOn(page, state, {
          ref: 'e1',
          do: 'click',
          expect: { role: 'link', name: 'Hold for pickup' },
          approved: true,
        })
      )
    ).toEqual({ ok: false, reason: 'changed' });
    expect(methods(page)).not.toContain('Input.dispatchMouseEvent');
  });

  it("won't click when something else is on top of the element", async () => {
    const page = chromium({ ...SHOP, 99: { role: 'menuitem', name: 'Delete' } });
    const state = newInspectState();
    await snapshotPage(page, state, 10_000);
    page.hitAt = 99;
    expect(
      await settle(
        actOn(page, state, {
          ref: 'e1',
          do: 'click',
          expect: { role: 'link', name: 'Hold for pickup' },
          approved: true,
        })
      )
    ).toEqual({ ok: false, reason: 'covered' });
    expect(
      page.sent
        .filter((entry) => entry.method === 'Input.dispatchMouseEvent')
        .map((e) => e.params?.type)
    ).not.toContain('mousePressed');
  });

  it('clicks an element the page had to scroll to, checking what is on top in page coordinates', async () => {
    const page = chromium(SHOP);
    const state = newInspectState();
    await snapshotPage(page, state, 10_000);
    page.scroll = { x: 0, y: 1104 };
    const result = await settle(
      actOn(page, state, {
        ref: 'e1',
        do: 'click',
        expect: { role: 'link', name: 'Hold for pickup' },
        approved: true,
      })
    );
    expect(result).toEqual({ ok: true });
    const hitTest = page.sent.find((entry) => entry.method === 'DOM.getNodeForLocation');
    expect(hitTest?.params).toMatchObject({ x: 60, y: 1144 });
    const mouse = page.sent.filter((entry) => entry.method === 'Input.dispatchMouseEvent');
    expect(mouse[1].params).toMatchObject({ type: 'mousePressed', x: 60, y: 40 });
  });

  it("still won't click when something covers an element the page scrolled to", async () => {
    const page = chromium({ ...SHOP, 99: { role: 'menuitem', name: 'Delete' } });
    const state = newInspectState();
    await snapshotPage(page, state, 10_000);
    page.scroll = { x: 30, y: 1104 };
    page.hitAt = 99;
    expect(
      await settle(
        actOn(page, state, {
          ref: 'e1',
          do: 'click',
          expect: { role: 'link', name: 'Hold for pickup' },
          approved: true,
        })
      )
    ).toEqual({ ok: false, reason: 'covered' });
    expect(
      page.sent
        .filter((entry) => entry.method === 'Input.dispatchMouseEvent')
        .map((e) => e.params?.type)
    ).not.toContain('mousePressed');
  });

  it("won't type when the page moved the focus somewhere else", async () => {
    const page = chromium(SHOP);
    const state = newInspectState();
    await snapshotPage(page, state, 10_000);
    page.stealFocus = true;
    expect(
      await settle(
        actOn(page, state, {
          ref: 'e2',
          do: 'type',
          text: 'Mila',
          expect: { role: 'textbox', name: 'Name for the hold' },
          approved: true,
        })
      )
    ).toEqual({ ok: false, reason: 'unfocused' });
    expect(methods(page)).not.toContain('Input.insertText');
  });

  it("won't type into a combobox that isn't editable, like a select menu", async () => {
    const page = chromium({ 50: { role: 'combobox', name: 'Format' } });
    const state = newInspectState();
    await snapshotPage(page, state, 10_000);
    expect(
      await settle(
        actOn(page, state, {
          ref: 'e1',
          do: 'type',
          text: 'x',
          expect: { role: 'combobox', name: 'Format' },
          approved: true,
        })
      )
    ).toEqual({ ok: false, reason: 'not_text' });
  });

  it.each(['gone', 'threw', 'unselected'] as const)(
    "doesn't insert when the field can't be selected first (%s)",
    async (failure) => {
      const page = chromium(SHOP);
      page.selectFails = failure;
      const state = newInspectState();
      await snapshotPage(page, state, 10_000);
      const result = await settle(
        actOn(page, state, {
          ref: 'e2',
          do: 'type',
          text: 'Mila',
          expect: { role: 'textbox', name: 'Name for the hold' },
          approved: true,
        })
      );
      // Inserting anyway would add to what the field held instead of replacing it.
      expect(result).toEqual({ ok: false, reason: 'stale' });
      expect(methods(page)).not.toContain('Input.insertText');
    }
  );

  it.each([
    ['click', 'Input.dispatchMouseEvent'],
    ['click', 'DOM.getNodeForLocation'],
    ['type', 'Input.insertText'],
    ['press', 'Input.dispatchKeyEvent'],
  ] as const)(
    "reports Skink's own failure, not a changed page, when a %s breaks at %s",
    async (action, method) => {
      const page = chromium(SHOP);
      const state = newInspectState();
      await snapshotPage(page, state, 10_000);
      page.breaks = { method, message: 'Internal error' };
      const result = await settle(
        actOn(page, state, {
          ref: action === 'click' ? 'e1' : 'e2',
          do: action,
          ...(action === 'type' ? { text: 'Mila' } : {}),
          ...(action === 'press' ? { key: 'Tab' as const } : {}),
          expect:
            action === 'click'
              ? { role: 'link', name: 'Hold for pickup' }
              : { role: 'textbox', name: 'Name for the hold' },
          approved: true,
        })
      );
      expect(result).toEqual({ ok: false, reason: 'failed', error: 'Internal error' });
    }
  );

  it.each(['type', 'press'] as const)(
    "says a %s target can't take the keyboard, rather than blaming Skink, when the page won't let it be focused",
    async (action) => {
      const page = chromium(SHOP);
      const state = newInspectState();
      await snapshotPage(page, state, 10_000);
      page.breaks = { method: 'DOM.focus', message: 'Element is not focusable' };
      expect(
        await settle(
          actOn(page, state, {
            ref: 'e2',
            do: action,
            ...(action === 'type' ? { text: 'Mila' } : { key: 'Tab' as const }),
            expect: { role: 'textbox', name: 'Name for the hold' },
            approved: true,
          })
        )
      ).toEqual({ ok: false, reason: 'unfocusable' });
      expect(methods(page)).not.toContain('Input.insertText');
      expect(methods(page)).not.toContain('Input.dispatchKeyEvent');
    }
  );

  it.each([
    'No node with given id found',
    'Could not find node with given id',
    'Node with given id does not belong to the document',
    'Cannot find context with specified id',
    'Execution context was destroyed.',
    'Could not find object with given id',
    'Could not compute content quads.',
    'Debugger is not attached to the target.',
    'No target with given id found',
    'Inspected target navigated or closed',
    'Target closed.',
  ])('still calls it stale when Chromium says the element is gone: %s', async (message) => {
    const page = chromium(SHOP);
    const state = newInspectState();
    await snapshotPage(page, state, 10_000);
    page.breaks = { method: 'Input.dispatchMouseEvent', message };
    expect(
      await settle(
        actOn(page, state, {
          ref: 'e1',
          do: 'click',
          expect: { role: 'link', name: 'Hold for pickup' },
          approved: true,
        })
      )
    ).toEqual({ ok: false, reason: 'stale' });
  });

  it('still calls it stale when the page closes mid-action, whatever the error says', async () => {
    const page = chromium(SHOP);
    const state = newInspectState();
    await snapshotPage(page, state, 10_000);
    page.breaks = {
      method: 'Input.dispatchMouseEvent',
      message: 'Target closed',
      closesPage: true,
    };
    expect(
      await settle(
        actOn(page, state, {
          ref: 'e1',
          do: 'click',
          expect: { role: 'link', name: 'Hold for pickup' },
          approved: true,
        })
      )
    ).toEqual({ ok: false, reason: 'stale' });
  });

  it('still calls it stale when the page navigates mid-action, whatever the error says', async () => {
    const page = chromium(SHOP);
    const state = newInspectState();
    await snapshotPage(page, state, 10_000);
    const original = page.debugger.sendCommand.getMockImplementation()!;
    page.debugger.sendCommand.mockImplementation(async (method, params) => {
      if (method === 'Input.dispatchMouseEvent') {
        forgetRefs(state);
        throw new Error('Internal error');
      }
      return original(method, params);
    });
    expect(
      await settle(
        actOn(page, state, {
          ref: 'e1',
          do: 'click',
          expect: { role: 'link', name: 'Hold for pickup' },
          approved: true,
        })
      )
    ).toEqual({ ok: false, reason: 'stale' });
  });

  it("skips a click that wasn't approved if it now always asks, since an earlier action may have changed the form", async () => {
    const page = chromium({ 42: { role: 'button', name: 'Weiter' } });
    const state = newInspectState();
    await snapshotPage(page, state, 10_000);
    page.live[42] = { role: 'button', name: 'Weiter', clickAlwaysAsks: 'form' };
    const request = {
      ref: 'e1',
      do: 'click' as const,
      expect: { role: 'button', name: 'Weiter' },
      approved: false,
    };
    expect(await settle(actOn(page, state, request))).toEqual({ ok: false, reason: 'now_asks' });
    expect(methods(page)).not.toContain('Input.dispatchMouseEvent');
    expect(await settle(actOn(page, state, { ...request, approved: true }))).toEqual({ ok: true });
  });

  it('accepts only well-formed requests from the renderer', () => {
    const expect_ = { role: 'link', name: 'Hold' };
    expect(asActRequest({ ref: 'e1', do: 'click', expect: expect_ })).toEqual({
      ref: 'e1',
      do: 'click',
      expect: expect_,
      approved: false,
    });
    expect(
      asActRequest({ ref: 'e1', do: 'click', expect: expect_, approved: 'yes' })
    ).toMatchObject({ approved: false });
    expect(asActRequest({ ref: 'e1', do: 'click', expect: expect_, approved: true })).toMatchObject(
      {
        approved: true,
      }
    );
    expect(asActRequest({ ref: 'e1', do: 'type', expect: expect_ })).toBeNull();
    expect(asActRequest({ ref: 'e1', do: 'submit', expect: expect_ })).toBeNull();
    expect(asActRequest({ ref: 'e1', do: 'click' })).toBeNull();
    expect(asActRequest(null)).toBeNull();
  });

  it('accepts a press only with one of the fixed keys, never arbitrary text', () => {
    const expect_ = { role: 'textbox', name: 'Name for the hold' };
    expect(asActRequest({ ref: 'e1', do: 'press', key: 'Enter', expect: expect_ })).toEqual({
      ref: 'e1',
      do: 'press',
      key: 'Enter',
      expect: expect_,
      approved: false,
    });
    expect(asActRequest({ ref: 'e1', do: 'press', key: 'Escape', expect: expect_ })).toMatchObject({
      key: 'Escape',
    });
    expect(asActRequest({ ref: 'e1', do: 'press', key: 'F5', expect: expect_ })).toBeNull();
    expect(asActRequest({ ref: 'e1', do: 'press', key: 'a', expect: expect_ })).toBeNull();
    expect(asActRequest({ ref: 'e1', do: 'press', key: 'Ctrl+Enter', expect: expect_ })).toBeNull();
    expect(asActRequest({ ref: 'e1', do: 'press', expect: expect_ })).toBeNull();
  });
});

// The check runs inside the page, so these use real documents. It reads
// structure only, so the words on the page, in any language, change nothing.
describe('what makes a click always ask, read from the page', () => {
  function asks(html: string, selector: string): false | 'form' | 'sensitive' {
    document.body.innerHTML = html;
    const element = document.querySelector(selector);
    if (!element) throw new Error(`no ${selector}`);
    return clickAlwaysAsks.call(element);
  }

  // As the page would run it: from source, with nothing from this module.
  function asksFromSource(html: string, selector: string): false | 'form' | 'sensitive' {
    document.body.innerHTML = html;
    const element = document.querySelector(selector);
    const fn = new Function(`return (${clickAlwaysAsks.toString()})`)() as (
      this: Element
    ) => false | 'form' | 'sensitive';
    return fn.call(element!);
  }

  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('asks for Enter in a field of a form that sends, which submits it, but not for a click on the field', () => {
    const html =
      '<form method="post" action="/comments"><input name="c" type="text"><button type="submit">Send</button></form>';
    expect(asks(html, 'input')).toBe(false);
    document.body.innerHTML = html;
    expect(clickAlwaysAsks.call(document.querySelector('input')!, 'Enter')).toBe('form');
    const fromSource = new Function(`return (${clickAlwaysAsks.toString()})`)() as (
      this: Element,
      pressed?: string
    ) => false | 'form' | 'sensitive';
    expect(fromSource.call(document.querySelector('input')!, 'Enter')).toBe('form');
    // A search box submits with GET, which only loads a page.
    document.body.innerHTML = '<form action="/search"><input name="q" type="search"></form>';
    expect(clickAlwaysAsks.call(document.querySelector('input')!, 'Enter')).toBe(false);
    // A checkbox doesn't submit on Enter.
    document.body.innerHTML = '<form method="post"><input type="checkbox"></form>';
    expect(clickAlwaysAsks.call(document.querySelector('input')!, 'Enter')).toBe(false);
  });

  it('asks, naming a form send, for a button that submits a form that sends', () => {
    const form = '<form method="post" action="/comments"><textarea name="c"></textarea>';
    expect(asks(`${form}<button>Go</button></form>`, 'button')).toBe('form');
    expect(asks(`${form}<input type="submit" value="Go"></form>`, 'input[type=submit]')).toBe(
      'form'
    );
    expect(asks(`${form}<input type="image" alt="Go"></form>`, 'input[type=image]')).toBe('form');
    expect(asks('<form id="f" method="post"></form><button form="f">Go</button>', 'button')).toBe(
      'form'
    );
    expect(asks('<form method="get"><button formmethod="post">Go</button></form>', 'button')).toBe(
      'form'
    );
  });

  it('asks the same on a page in another language', () => {
    expect(
      asks(
        '<form method="post" action="/kommentare"><textarea></textarea><button>Weiter</button></form>',
        'button'
      )
    ).toBe('form');
    expect(
      asks(
        '<form method="post"><button>\u9001\u4fe1</button><button type="button">\u2795</button></form>',
        'button[type=button]'
      )
    ).toBe(false);
    expect(asks('<button>Supprimer</button><a href="/aide">Aide</a>', 'button')).toBe(false);
  });

  it('asks, naming a sensitive field, for any click in a form with password or card fields', () => {
    const payment =
      '<form><input autocomplete="cc-number"><button type="button">Next</button><a href="#t">Terms</a></form>';
    expect(asks(payment, 'button')).toBe('sensitive');
    expect(asks(payment, 'a')).toBe('sensitive');
    expect(
      asks('<form><input type="password"><button type="button">Show</button></form>', 'button')
    ).toBe('sensitive');
    expect(
      asks(
        '<form id="f"><button type="button">Next</button></form><input type="password" form="f">',
        'button'
      )
    ).toBe('sensitive');
    expect(
      asks(
        '<form><input autocomplete="section-pay shipping cc-exp"><span role="button">x</span></form>',
        'span'
      )
    ).toBe('sensitive');
    expect(
      asks(
        '<form><iframe allow="payment *; clipboard-write"></iframe><button type="button">Pay</button></form>',
        'button'
      )
    ).toBe('sensitive');
  });

  it("checks the page when the target is in no form, but not other forms' fields", () => {
    expect(
      asks(
        '<div><input autocomplete="cc-csc"><div role="button">Bestellen</div></div>',
        '[role=button]'
      )
    ).toBe('sensitive');
    expect(asks('<iframe allowpaymentrequest></iframe><button>Buy</button>', 'button')).toBe(
      'sensitive'
    );
    const loginInHeader =
      '<header><form method="post"><input type="password"><button>Log in</button></form></header><a href="/next">Next</a>';
    expect(asks(loginInHeader, 'a')).toBe('sensitive');
    expect(
      asks(
        '<form method="post"><input type="password"></form><form method="get"><button>Search</button></form>',
        'form[method=get] button'
      )
    ).toBe(false);
  });

  it("leaves a search or filter form's submit to the agent's judgment", () => {
    expect(
      asks('<form action="/search"><input name="q"><button>Search</button></form>', 'button')
    ).toBe(false);
    expect(
      asks(
        '<form method="GET"><select name="sort"></select><input type="submit"></form>',
        'input[type=submit]'
      )
    ).toBe(false);
    expect(asks('<form method="dialog"><button>Close</button></form>', 'button')).toBe(false);
    expect(asks('<form method="post"><button type="button">More</button></form>', 'button')).toBe(
      false
    );
    expect(asks('<a href="/next">Next</a>', 'a')).toBe(false);
  });

  it('works when sent to the page as source', () => {
    expect(asksFromSource('<form method="post"><button>Envoyer</button></form>', 'button')).toBe(
      'form'
    );
    expect(asksFromSource('<a href="/x">x</a>', 'a')).toBe(false);
  });
});

// Runs inside the page from source, so these use real documents. What it
// selects is what the inserted text replaces.
describe('selecting a field before typing, inside the page', () => {
  function selectFromSource(selector: string): void {
    const element = document.querySelector(selector);
    if (!element) throw new Error(`no ${selector}`);
    const fn = new Function(`return (${selectFieldContents.toString()})`)() as (
      this: Element
    ) => boolean;
    expect(fn.call(element)).toBe(true);
  }

  afterEach(() => {
    document.body.innerHTML = '';
    window.getSelection()?.removeAllRanges();
  });

  it('selects all of a text input', () => {
    document.body.innerHTML = '<input value="old text">';
    selectFromSource('input');
    const input = document.querySelector('input')!;
    expect([input.selectionStart, input.selectionEnd]).toEqual([0, 'old text'.length]);
  });

  it('selects all of a text area', () => {
    document.body.innerHTML = '<textarea>first line\nsecond line</textarea>';
    selectFromSource('textarea');
    const area = document.querySelector('textarea')!;
    expect([area.selectionStart, area.selectionEnd]).toEqual([0, area.value.length]);
  });

  it('selects all of a content-editable field and nothing outside it', () => {
    document.body.innerHTML =
      '<p>before</p><div contenteditable="true">old <b>rich</b> text</div><p>after</p>';
    selectFromSource('[contenteditable]');
    expect(window.getSelection()?.toString()).toBe('old rich text');
  });
});
