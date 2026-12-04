// Reading the pane's accessibility tree and pointing at an element, through
// Chromium's own debugger protocol rather than script in the page. The page
// can't see or change what this reads, and the highlight is drawn by
// Chromium's overlay, outside the page's DOM. Kept structural so tests don't
// need Electron.
import { formatAxTree, type AxNode } from './webPaneAxTree';

export interface InspectTarget {
  debugger: {
    isAttached(): boolean;
    attach(protocolVersion?: string): void;
    sendCommand(method: string, params?: Record<string, unknown>): Promise<unknown>;
  };
  isDestroyed(): boolean;
  getURL(): string;
  getTitle(): string;
}

export interface InspectState {
  refs: Map<string, number>;
  // Refs name elements on the page the snapshot was taken on, and nowhere else.
  url: string | null;
  // Bumped on every navigation, so a snapshot that spans one is dropped.
  generation: number;
  nextRef: number;
  highlightTimer?: ReturnType<typeof setTimeout>;
}

export interface WebPaneSnapshot {
  url: string;
  title: string;
  outline: string;
  truncated: boolean;
}

export type PointResult = { ok: true } | { ok: false; reason: 'stale' };

const HIGHLIGHT_MS = 6_000;
// Chromium paints each CSS box separately, so content, padding and border all
// get the tint; most buttons are padding and no border.
const TINT = { r: 255, g: 170, b: 0, a: 0.55 };
const HIGHLIGHT = {
  showInfo: false,
  contentColor: TINT,
  paddingColor: TINT,
  borderColor: { r: 230, g: 110, b: 0, a: 0.9 },
};

export function newInspectState(): InspectState {
  return { refs: new Map(), url: null, generation: 0, nextRef: 1 };
}

export function forgetRefs(state: InspectState): void {
  state.refs.clear();
  state.url = null;
  state.generation += 1;
}

export function disposeInspect(state: InspectState): void {
  forgetRefs(state);
  if (state.highlightTimer) clearTimeout(state.highlightTimer);
  state.highlightTimer = undefined;
}

function ensureAttached(target: InspectTarget): void {
  if (!target.debugger.isAttached()) target.debugger.attach('1.3');
}

export async function snapshotPage(
  target: InspectTarget,
  state: InspectState,
  limit: number
): Promise<WebPaneSnapshot> {
  ensureAttached(target);
  const url = target.getURL();
  const generation = state.generation;
  const result = (await target.debugger.sendCommand('Accessibility.getFullAXTree')) as {
    nodes?: AxNode[];
  };
  if (state.generation !== generation || target.getURL() !== url) {
    throw new Error('The page changed while reading it.');
  }
  const { text, refs, truncated } = formatAxTree(result.nodes ?? [], limit, state.nextRef);
  state.nextRef += refs.size;
  state.refs = refs;
  state.url = url;
  return { url, title: target.getTitle(), outline: text, truncated };
}

export async function pointAt(
  target: InspectTarget,
  state: InspectState,
  ref: string,
  origin?: string
): Promise<PointResult> {
  const backendNodeId = state.refs.get(ref);
  const url = target.getURL();
  if (backendNodeId === undefined || state.url !== url) return { ok: false, reason: 'stale' };
  // The renderer checked the user's setting for this origin; main makes sure
  // the page is still on it.
  if (origin !== undefined && new URL(url).origin !== origin) {
    return { ok: false, reason: 'stale' };
  }
  try {
    ensureAttached(target);
    await target.debugger.sendCommand('DOM.scrollIntoViewIfNeeded', { backendNodeId });
    // Chromium's order: the overlay needs the DOM agent on first.
    await target.debugger.sendCommand('DOM.enable');
    await target.debugger.sendCommand('Overlay.enable');
    await target.debugger.sendCommand('Overlay.highlightNode', {
      highlightConfig: HIGHLIGHT,
      backendNodeId,
    });
  } catch {
    return { ok: false, reason: 'stale' };
  }
  if (state.highlightTimer) clearTimeout(state.highlightTimer);
  state.highlightTimer = setTimeout(() => {
    state.highlightTimer = undefined;
    if (target.isDestroyed()) return;
    target.debugger.sendCommand('Overlay.hideHighlight').catch(() => {});
  }, HIGHLIGHT_MS);
  return { ok: true };
}
