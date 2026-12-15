// Clicking and typing in the pane for the agent, as real input through
// Chromium's debugger, on elements named by refs from webpane_snapshot. The
// renderer decides whether an action may run (acp/webPane.ts and the level
// gate); this only runs what it was given, and only on the element the user
// approved: the same role and name, on the same page. Anything else is skipped,
// never substituted.
import {
  ensureAttached,
  highlight,
  liveRef,
  staleOrFailed,
  type InspectState,
  type InspectTarget,
} from './webPaneInspect';

export interface ActTarget {
  role: string;
  name: string;
  under?: string;
}

// Why a click or Enter on a target always asks, read from the page's
// structure: it submits a form that sends, or it's near a password or card
// field or a payment frame. `false` means neither applies, and 'unchecked'
// means the page couldn't be asked (acp/webPane.ts turns this into the
// reason the user sees, in the same shape as AlwaysAsksReason there).
export type StructuralAskReason = false | 'form' | 'sensitive' | 'unchecked';

// What the renderer's gate gets for each ref: what the user will approve, and
// why a click on it always asks, if it does.
export interface DescribedTarget extends ActTarget {
  clickAlwaysAsks: StructuralAskReason;
  /** Why pressing Enter on it always asks: in a form's field, Enter submits the form. */
  enterAlwaysAsks: StructuralAskReason;
}

// A key is never arbitrary text: this fixed set is what a page's own key
// handlers expect, and nothing here can type words from the user's memory.
export const PRESS_KEYS = [
  'Enter',
  'Escape',
  'Tab',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'Space',
  'Backspace',
  'Delete',
] as const;
export type PressKey = (typeof PRESS_KEYS)[number];

export interface ActRequest {
  ref: string;
  do: 'click' | 'type' | 'press';
  text?: string;
  key?: PressKey;
  expect: ActTarget;
  // Whether the user approved this batch. If not, a click that now always asks
  // (an earlier action may have changed the form) is skipped. Pressing Enter
  // in a form that sends is judged the same way (see clickAlwaysAsksOn below).
  approved: boolean;
}

export type ActSkip =
  | 'stale'
  | 'changed'
  | 'disabled'
  | 'not_text'
  | 'covered'
  | 'unfocused'
  | 'unfocusable'
  | 'now_asks'
  | 'failed';
// `error` comes with `failed` only, for main's log; it never reaches the agent.
export type ActResult = { ok: true } | { ok: false; reason: ActSkip; error?: string };

// Long enough to see the highlight land before the page reacts.
const SHOW_BEFORE_ACTING_MS = 400;
const TEXT_ROLES = new Set(['textbox', 'searchbox', 'combobox', 'spinbutton', 'TextField']);

/** Main's own check of what the renderer asked for; anything malformed does nothing. */
export function asActRequest(value: unknown): ActRequest | null {
  if (typeof value !== 'object' || value === null) return null;
  const r = value as Record<string, unknown>;
  const expect = r.expect as Record<string, unknown> | undefined;
  if (typeof r.ref !== 'string' || (r.do !== 'click' && r.do !== 'type' && r.do !== 'press'))
    return null;
  if (typeof expect?.role !== 'string' || typeof expect.name !== 'string') return null;
  if (r.do === 'type' && typeof r.text !== 'string') return null;
  if (r.do === 'press' && !(typeof r.key === 'string' && isPressKey(r.key))) return null;
  return {
    ref: r.ref,
    do: r.do,
    ...(r.do === 'type' ? { text: r.text as string } : {}),
    ...(r.do === 'press' ? { key: r.key as PressKey } : {}),
    expect: { role: expect.role, name: expect.name },
    approved: r.approved === true,
  };
}

function isPressKey(value: string): value is PressKey {
  return (PRESS_KEYS as readonly string[]).includes(value);
}

// Runs in the page with `this` as the target, and is sent there as source, so
// it must not reach for anything outside itself. It reads structure only, never
// words, so it works in any language (distro/web-panes.md, "What always asks").
// A click always asks when it submits a form that sends (not a GET form, which
// only loads a page), or when its form, or the page if it's in no form, has
// password or card fields, or a frame allowed to take payments.
// Pressing Enter in a form's text field submits the form, as its submit button
// would, so `pressed` 'Enter' judges the field as that button.
export function clickAlwaysAsks(this: Element, pressed?: string): false | 'form' | 'sensitive' {
  const el = this as Element & { form?: Element | null; type?: string };
  const tag = el.tagName.toLowerCase();
  const form = el.form ?? el.closest('form');
  const notSubmittedByEnter = [
    'button',
    'checkbox',
    'radio',
    'file',
    'reset',
    'hidden',
    'range',
    'color',
  ];
  const submitsOnEnter =
    pressed === 'Enter' &&
    tag === 'input' &&
    !notSubmittedByEnter.includes((el.type ?? 'text').toLowerCase());
  const isSubmit =
    submitsOnEnter ||
    (tag === 'button' && el.type === 'submit') ||
    (tag === 'input' && (el.type === 'submit' || el.type === 'image'));
  if (form && isSubmit) {
    const method = (el.getAttribute('formmethod') ?? form.getAttribute('method') ?? 'get')
      .trim()
      .toLowerCase();
    if (method === 'post') return 'form';
  }
  const scope = form ?? el.ownerDocument;
  // A form's elements include fields attached from outside it with form=.
  const fields = form
    ? [
        ...Array.from((form as Element & { elements?: ArrayLike<Element> }).elements ?? []),
        ...Array.from(form.querySelectorAll('[autocomplete]')),
      ]
    : Array.from(scope.querySelectorAll('input, [autocomplete]'));
  const sensitiveAutocomplete = (value: string) =>
    value
      .toLowerCase()
      .split(/\s+/)
      .some(
        (token) =>
          token.startsWith('cc-') || token === 'current-password' || token === 'new-password'
      );
  for (const field of fields) {
    if (
      field.tagName.toLowerCase() === 'input' &&
      (field as HTMLInputElement).type === 'password'
    ) {
      return 'sensitive';
    }
    if (sensitiveAutocomplete(field.getAttribute('autocomplete') ?? '')) return 'sensitive';
  }
  for (const frame of Array.from(scope.querySelectorAll('iframe'))) {
    if (frame.hasAttribute('allowpaymentrequest')) return 'sensitive';
    if (/(^|[\s;])payment(\s|;|$)/i.test(frame.getAttribute('allow') ?? '')) return 'sensitive';
  }
  return false;
}

// Runs in the page with `this` as the field, sent as source like
// clickAlwaysAsks, and says whether it selected. Checks for select() rather
// than using instanceof, which fails for a field in a frame with its own globals.
export function selectFieldContents(this: Element): boolean {
  const field = this as Element & { select?: () => void };
  if (typeof field.select === 'function') {
    field.select();
    return true;
  }
  const selection = field.ownerDocument.defaultView?.getSelection();
  if (!selection) return false;
  const range = field.ownerDocument.createRange();
  range.selectNodeContents(field);
  selection.removeAllRanges();
  selection.addRange(range);
  return true;
}

// Asked of the page itself; if it can't be asked, the caller is told so
// rather than guessing a reason, and still asks the user to be safe.
async function clickAlwaysAsksOn(
  target: InspectTarget,
  backendNodeId: number,
  pressed?: 'Enter'
): Promise<StructuralAskReason> {
  try {
    ensureAttached(target);
    const { object } = (await target.debugger.sendCommand('DOM.resolveNode', {
      backendNodeId,
    })) as { object?: { objectId?: string } };
    if (!object?.objectId) return 'unchecked';
    const { result } = (await target.debugger.sendCommand('Runtime.callFunctionOn', {
      objectId: object.objectId,
      // The key goes in the source rather than as an argument, so the call
      // stays one CDP shape: arguments here are only ever node references.
      functionDeclaration: pressed
        ? `function () { return (${clickAlwaysAsks.toString()}).call(this, ${JSON.stringify(pressed)}); }`
        : clickAlwaysAsks.toString(),
      returnByValue: true,
    })) as { result?: { value?: unknown } };
    const value = result?.value;
    return value === 'form' || value === 'sensitive'
      ? value
      : value === false
        ? false
        : 'unchecked';
  } catch {
    return 'unchecked';
  }
}

export async function describeRefs(
  target: InspectTarget,
  state: InspectState,
  refs: string[]
): Promise<Array<DescribedTarget | null>> {
  const described: Array<DescribedTarget | null> = [];
  for (const ref of refs) {
    const entry = liveRef(target, state, ref);
    if (!entry) {
      described.push(null);
      continue;
    }
    described.push({
      role: entry.role,
      name: entry.name,
      ...(entry.under ? { under: entry.under } : {}),
      clickAlwaysAsks: await clickAlwaysAsksOn(target, entry.backendId),
      enterAlwaysAsks: await clickAlwaysAsksOn(target, entry.backendId, 'Enter'),
    });
  }
  return described;
}

interface AxProperty {
  name: string;
  value: { value?: unknown };
}

interface NodeNow {
  role: string;
  name: string;
  disabled: boolean;
  editable: boolean;
  focused: boolean;
}

async function currentNode(target: InspectTarget, backendNodeId: number): Promise<NodeNow | null> {
  const result = (await target.debugger.sendCommand('Accessibility.getPartialAXTree', {
    backendNodeId,
    fetchRelatives: false,
  })) as {
    nodes?: Array<{
      role?: { value?: unknown };
      name?: { value?: unknown };
      properties?: AxProperty[];
      backendDOMNodeId?: number;
    }>;
  };
  const node =
    result.nodes?.find((candidate) => candidate.backendDOMNodeId === backendNodeId) ??
    result.nodes?.[0];
  if (!node) return null;
  const property = (name: string) => node.properties?.find((p) => p.name === name)?.value.value;
  return {
    role: String(node.role?.value ?? ''),
    name: String(node.name?.value ?? ''),
    disabled: property('disabled') === true,
    editable: typeof property('editable') === 'string' && property('editable') !== '',
    focused: property('focused') === true,
  };
}

// Still the element the user approved, and usable. Run right before input is
// sent, since the page may have changed while the action was being shown.
async function check(
  target: InspectTarget,
  backendNodeId: number,
  request: ActRequest
): Promise<ActSkip | null> {
  const node = await currentNode(target, backendNodeId);
  if (!node) return 'stale';
  if (node.role !== request.expect.role || node.name !== request.expect.name) return 'changed';
  if (node.disabled) return 'disabled';
  if (
    request.do === 'type' &&
    !(TEXT_ROLES.has(node.role) && (node.editable || node.role !== 'combobox'))
  ) {
    return 'not_text';
  }
  return null;
}

// Whether the element at the point is the target or inside it, so a menu,
// banner or frame drawn over it can't take the click. The point is in
// viewport coordinates, like the quads and the mouse events, but
// DOM.getNodeForLocation takes document ones, so add how far the page is
// scrolled. Without it, a click below the first screen tested the wrong spot.
async function hitsTarget(
  target: InspectTarget,
  backendNodeId: number,
  x: number,
  y: number
): Promise<boolean> {
  const { cssVisualViewport } = (await target.debugger.sendCommand('Page.getLayoutMetrics')) as {
    cssVisualViewport: { pageX: number; pageY: number };
  };
  const { backendNodeId: hit } = (await target.debugger.sendCommand('DOM.getNodeForLocation', {
    x: Math.round(x + cssVisualViewport.pageX),
    y: Math.round(y + cssVisualViewport.pageY),
    includeUserAgentShadowDOM: false,
  })) as { backendNodeId?: number };
  if (hit === undefined) return false;
  if (hit === backendNodeId) return true;
  const resolve = async (id: number) =>
    (
      (await target.debugger.sendCommand('DOM.resolveNode', { backendNodeId: id })) as {
        object?: { objectId?: string };
      }
    ).object?.objectId;
  const [self, other] = [await resolve(backendNodeId), await resolve(hit)];
  if (!self || !other) return false;
  const { result } = (await target.debugger.sendCommand('Runtime.callFunctionOn', {
    objectId: self,
    functionDeclaration:
      // A label stands in for its control: a visually hidden checkbox is
      // clicked through its label.
      'function (hit) { const own = [this, ...(this.labels || [])]; for (let n = hit; n; n = n.parentNode || n.host) { if (own.includes(n)) return true; } return false; }',
    arguments: [{ objectId: other }],
    returnByValue: true,
  })) as { result?: { value?: unknown } };
  return result?.value === true;
}

async function click(target: InspectTarget, backendNodeId: number): Promise<ActSkip | null> {
  const { quads } = (await target.debugger.sendCommand('DOM.getContentQuads', {
    backendNodeId,
  })) as { quads?: number[][] };
  const quad = quads?.[0];
  if (!quad || quad.length < 8) return 'covered';
  const x = (quad[0] + quad[2] + quad[4] + quad[6]) / 4;
  const y = (quad[1] + quad[3] + quad[5] + quad[7]) / 4;
  if (!(await hitsTarget(target, backendNodeId, x, y))) return 'covered';
  const mouse = { x, y, button: 'left', clickCount: 1 };
  await target.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  await target.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mousePressed', ...mouse });
  await target.debugger.sendCommand('Input.dispatchMouseEvent', {
    type: 'mouseReleased',
    ...mouse,
  });
  return null;
}

// The pane's page, as main holds it: a <webview> guest inside the app's window.
export interface PaneTarget extends InspectTarget {
  id: number;
  hostWebContents: { executeJavaScript(code: string): Promise<unknown> } | null;
}

// Neither the guest's own focus() nor its isFocused() reflects the app's
// window: focusing the <webview> element there is what moves the keyboard.
const focusPaneScript = (id: number) =>
  `(() => { const pane = [...document.querySelectorAll('webview')].find((w) => w.getWebContentsId() === ${id}); if (!pane) return false; window.__skinkReturnFocus ??= {}; window.__skinkReturnFocus[${id}] = document.activeElement === pane ? undefined : document.activeElement; pane.focus(); return true; })()`;
const returnFocusScript = (id: number) =>
  `(() => { const el = window.__skinkReturnFocus?.[${id}]; if (window.__skinkReturnFocus) delete window.__skinkReturnFocus[${id}]; if (el && el.isConnected) el.focus(); })()`;

async function type(
  target: PaneTarget,
  backendNodeId: number,
  text: string
): Promise<ActSkip | null> {
  // Chromium drops typed text on a page without the keyboard, and while the
  // agent works the keyboard is usually in the chat. The page gets it for
  // the typing, and the chat gets it back after, so what the user types
  // next doesn't land in the page.
  const host = target.hostWebContents;
  await host?.executeJavaScript(focusPaneScript(target.id));
  try {
    return await typeFocused(target, backendNodeId, text);
  } finally {
    await host?.executeJavaScript(returnFocusScript(target.id));
  }
}

// A page can mark something a text box or a button without letting it take
// the keyboard (a span with role="textbox", say). Chromium refuses to focus it,
// and that's the page's doing, not Skink's.
async function focus(target: InspectTarget, backendNodeId: number): Promise<ActSkip | null> {
  try {
    await target.debugger.sendCommand('DOM.focus', { backendNodeId });
  } catch (error) {
    if (error instanceof Error && /not focusable/i.test(error.message)) return 'unfocusable';
    throw error;
  }
  if (!(await currentNode(target, backendNodeId))?.focused) return 'unfocused';
  return null;
}

async function typeFocused(
  target: InspectTarget,
  backendNodeId: number,
  text: string
): Promise<ActSkip | null> {
  // Page script can move the focus as a field gains it; typing then would
  // land somewhere the user never approved.
  const notFocused = await focus(target, backendNodeId);
  if (notFocused) return notFocused;
  // The inserted text replaces what the field held. Selecting it in the page,
  // not with a Select All key event, matters: Electron passes that key up to
  // the app's window too, whose Edit menu then selects the whole chat.
  const { object } = (await target.debugger.sendCommand('DOM.resolveNode', {
    backendNodeId,
  })) as { object?: { objectId?: string } };
  if (!object?.objectId) return 'stale';
  // Anything but a plain true, including a throw in the page (which CDP
  // resolves with), would leave the old contents for the text to join.
  const { result } = (await target.debugger.sendCommand('Runtime.callFunctionOn', {
    objectId: object.objectId,
    functionDeclaration: selectFieldContents.toString(),
    returnByValue: true,
  })) as { result?: { value?: unknown } };
  if (result?.value !== true) return 'stale';
  await target.debugger.sendCommand('Input.insertText', { text });
  return null;
}

// What identifies each key to the page, as a real keyboard would send it:
// Puppeteer's own US keyboard layout uses the same values. No modifiers, and
// only Enter and Space carry visible text, so the page's native key handling
// (a form's submit, a listbox's move, a space in a field) runs exactly as it
// would from the user's own keyboard.
const KEY_INFO: Record<PressKey, { key: string; code: string; keyCode: number; text?: string }> = {
  Enter: { key: 'Enter', code: 'Enter', keyCode: 13, text: '\r' },
  Escape: { key: 'Escape', code: 'Escape', keyCode: 27 },
  Tab: { key: 'Tab', code: 'Tab', keyCode: 9 },
  ArrowUp: { key: 'ArrowUp', code: 'ArrowUp', keyCode: 38 },
  ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40 },
  ArrowLeft: { key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37 },
  ArrowRight: { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39 },
  Space: { key: ' ', code: 'Space', keyCode: 32, text: ' ' },
  Backspace: { key: 'Backspace', code: 'Backspace', keyCode: 8 },
  Delete: { key: 'Delete', code: 'Delete', keyCode: 46 },
};

async function press(
  target: PaneTarget,
  backendNodeId: number,
  key: PressKey
): Promise<ActSkip | null> {
  // The same keyboard-borrowing type() needs: the page only sees the key once
  // it actually has the keyboard, and the chat gets it back after.
  const host = target.hostWebContents;
  await host?.executeJavaScript(focusPaneScript(target.id));
  try {
    return await pressFocused(target, backendNodeId, key);
  } finally {
    await host?.executeJavaScript(returnFocusScript(target.id));
  }
}

async function pressFocused(
  target: InspectTarget,
  backendNodeId: number,
  key: PressKey
): Promise<ActSkip | null> {
  // As with typing: page script can move the focus as a field gains it, and
  // the key would then land somewhere the user never approved.
  const notFocused = await focus(target, backendNodeId);
  if (notFocused) return notFocused;
  const { key: keyValue, code, keyCode, text } = KEY_INFO[key];
  const base = {
    key: keyValue,
    code,
    windowsVirtualKeyCode: keyCode,
    nativeVirtualKeyCode: keyCode,
  };
  await target.debugger.sendCommand('Input.dispatchKeyEvent', {
    type: 'keyDown',
    ...base,
    ...(text ? { text } : {}),
  });
  await target.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
  return null;
}

export async function actOn(
  target: PaneTarget,
  state: InspectState,
  request: ActRequest,
  origin?: string
): Promise<ActResult> {
  const entry = liveRef(target, state, request.ref, origin);
  if (!entry) return { ok: false, reason: 'stale' };
  const generation = state.generation;
  const stillHere = () => state.generation === generation && !target.isDestroyed();
  try {
    ensureAttached(target);
    const before = await check(target, entry.backendId, request);
    if (before) return { ok: false, reason: before };
    await highlight(target, state, entry.backendId);
    await new Promise((resolve) => setTimeout(resolve, SHOW_BEFORE_ACTING_MS));
    if (!stillHere()) return { ok: false, reason: 'stale' };
    const now = await check(target, entry.backendId, request);
    if (now) return { ok: false, reason: now };
    // Pressing Enter can submit a form the same as clicking its submit
    // button, and Space on a button clicks it, so both are judged by the same
    // page-side check (clickAlwaysAsksOn).
    const asksLikeAClick =
      request.do === 'click' ||
      (request.do === 'press' && (request.key === 'Enter' || request.key === 'Space'));
    if (
      asksLikeAClick &&
      !request.approved &&
      (await clickAlwaysAsksOn(
        target,
        entry.backendId,
        request.do === 'press' && request.key === 'Enter' ? 'Enter' : undefined
      ))
    ) {
      return { ok: false, reason: 'now_asks' };
    }
    const skipped =
      request.do === 'click'
        ? await click(target, entry.backendId)
        : request.do === 'press'
          ? await press(target, entry.backendId, request.key!)
          : await type(target, entry.backendId, request.text ?? '');
    if (skipped) return { ok: false, reason: skipped };
  } catch (error) {
    return staleOrFailed(error, !stillHere());
  }
  return { ok: true };
}
