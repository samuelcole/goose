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
  type InspectState,
  type InspectTarget,
} from './webPaneInspect';

export interface ActTarget {
  role: string;
  name: string;
  under?: string;
}

export interface ActRequest {
  ref: string;
  do: 'click' | 'type';
  text?: string;
  expect: ActTarget;
}

export type ActSkip = 'stale' | 'changed' | 'disabled' | 'not_text';
export type ActResult = { ok: true } | { ok: false; reason: ActSkip };

// Long enough to see the highlight land before the page reacts.
const SHOW_BEFORE_ACTING_MS = 400;
const TEXT_ROLES = new Set(['textbox', 'searchbox', 'combobox', 'spinbutton', 'TextField']);

export function describeRefs(
  target: InspectTarget,
  state: InspectState,
  refs: string[]
): Array<ActTarget | null> {
  return refs.map((ref) => {
    const entry = liveRef(target, state, ref);
    if (!entry) return null;
    return { role: entry.role, name: entry.name, ...(entry.under ? { under: entry.under } : {}) };
  });
}

interface AxProperty {
  name: string;
  value: { value?: unknown };
}

async function currentNode(
  target: InspectTarget,
  backendNodeId: number
): Promise<{ role: string; name: string; disabled: boolean } | null> {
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
  return {
    role: String(node.role?.value ?? ''),
    name: String(node.name?.value ?? ''),
    disabled:
      node.properties?.some((p) => p.name === 'disabled' && p.value.value === true) ?? false,
  };
}

async function click(target: InspectTarget, backendNodeId: number): Promise<void> {
  const { quads } = (await target.debugger.sendCommand('DOM.getContentQuads', {
    backendNodeId,
  })) as { quads?: number[][] };
  const quad = quads?.[0];
  if (!quad || quad.length < 8) throw new Error('The element has no box on screen.');
  const x = (quad[0] + quad[2] + quad[4] + quad[6]) / 4;
  const y = (quad[1] + quad[3] + quad[5] + quad[7]) / 4;
  const mouse = { x, y, button: 'left', clickCount: 1 };
  await target.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  await target.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mousePressed', ...mouse });
  await target.debugger.sendCommand('Input.dispatchMouseEvent', {
    type: 'mouseReleased',
    ...mouse,
  });
}

async function type(target: InspectTarget, backendNodeId: number, text: string): Promise<void> {
  await target.debugger.sendCommand('DOM.focus', { backendNodeId });
  // Replaces what the field held, the way a person would select it all first.
  const selectAll = {
    key: 'a',
    code: 'KeyA',
    windowsVirtualKeyCode: 65,
    commands: ['selectAll'],
  };
  await target.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...selectAll });
  await target.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'keyUp', ...selectAll });
  await target.debugger.sendCommand('Input.insertText', { text });
}

export async function actOn(
  target: InspectTarget,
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
    const node = await currentNode(target, entry.backendId);
    if (!node) return { ok: false, reason: 'stale' };
    if (node.role !== request.expect.role || node.name !== request.expect.name) {
      return { ok: false, reason: 'changed' };
    }
    if (node.disabled) return { ok: false, reason: 'disabled' };
    if (request.do === 'type' && !TEXT_ROLES.has(node.role)) {
      return { ok: false, reason: 'not_text' };
    }
    await highlight(target, state, entry.backendId);
    await new Promise((resolve) => setTimeout(resolve, SHOW_BEFORE_ACTING_MS));
    if (!stillHere()) return { ok: false, reason: 'stale' };
    if (request.do === 'click') await click(target, entry.backendId);
    else await type(target, entry.backendId, request.text ?? '');
  } catch {
    return { ok: false, reason: 'stale' };
  }
  return { ok: true };
}
