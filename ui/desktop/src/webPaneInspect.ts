// Reading the pane's accessibility tree and pointing at an element, through
// Chromium's own debugger protocol rather than script in the page. The page
// can't see or change what this reads, and the highlight is drawn by
// Chromium's overlay, outside the page's DOM. Kept structural so tests don't
// need Electron.
import { formatAxTree, type AxNode, type AxRef } from './webPaneAxTree';
import { findPassageScript } from './webPanePassage';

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
  refs: Map<string, AxRef>;
  // Refs name elements on the page the snapshot was taken on, and nowhere else.
  url: string | null;
  // Bumped on every navigation, so a snapshot that spans one is dropped.
  generation: number;
  nextRef: number;
  highlighted: boolean;
  // Bumped whenever the highlight is taken down, so a highlight still being
  // drawn when the user moved on is never left up.
  clears: number;
}

export interface WebPaneSnapshot {
  url: string;
  title: string;
  outline: string;
  truncated: boolean;
}

// `error` comes with `failed` only, for main's log; it never reaches the agent.
export type Unexpected =
  { ok: false; reason: 'stale' } | { ok: false; reason: 'failed'; error?: string };
export type PointResult = { ok: true } | Unexpected;
export type PassageResult = PointResult | { ok: false; reason: 'notFound' };

// What Chromium's debugger, or Electron's, says when the element, its page's
// script world or the page itself went away under a command. Anything else
// thrown while pointing or acting is Skink's own failure: calling it a changed
// page hid one for days (clicks below the first screen were all skipped).
const GONE = new RegExp(
  [
    'no node with given id',
    'could not find node with given id',
    'does not belong to the document',
    'could not compute content quads',
    'cannot find context with specified id',
    'execution context was destroyed',
    'could not find object with given id',
    'debugger is not attached',
    'no target with given id',
    'inspected target navigated or closed',
    'target closed',
  ].join('|'),
  'i'
);

/** A thrown error is a stale ref when the page moved on or the element went away. */
export function staleOrFailed(error: unknown, pageMovedOn: boolean): Unexpected {
  const message = error instanceof Error ? error.message : String(error);
  if (pageMovedOn || GONE.test(message)) return { ok: false, reason: 'stale' };
  return { ok: false, reason: 'failed', error: message };
}

// Chromium paints each CSS box separately, so content, padding and border all
// get the tint; most buttons are padding and no border.
const TINT = { r: 255, g: 170, b: 0, a: 0.55 };
const HIGHLIGHT = {
  showInfo: false,
  contentColor: TINT,
  paddingColor: TINT,
  borderColor: { r: 230, g: 110, b: 0, a: 0.9 },
};
// A passage is text the user reads through the tint, so it's lighter.
const PASSAGE_TINT = { r: 255, g: 190, b: 0, a: 0.28 };
const PASSAGE_HIGHLIGHT = {
  showInfo: false,
  contentColor: PASSAGE_TINT,
  paddingColor: PASSAGE_TINT,
  borderColor: { r: 230, g: 110, b: 0, a: 0.9 },
};
const PASSAGE_WORLD = 'skink-point';

export function newInspectState(): InspectState {
  return { refs: new Map(), url: null, generation: 0, nextRef: 1, highlighted: false, clears: 0 };
}

export function forgetRefs(state: InspectState): void {
  state.refs.clear();
  state.url = null;
  state.generation += 1;
}

export function disposeInspect(state: InspectState): void {
  forgetRefs(state);
  state.highlighted = false;
}

/** Takes down the agent's highlight, if one is up. */
export async function clearHighlight(target: InspectTarget, state: InspectState): Promise<void> {
  state.clears += 1;
  if (!state.highlighted) return;
  state.highlighted = false;
  if (target.isDestroyed() || !target.debugger.isAttached()) return;
  await target.debugger.sendCommand('Overlay.hideHighlight').catch(() => {});
}

export function ensureAttached(target: InspectTarget): void {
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
  const { text, refs, truncated } = formatAxTree(result.nodes ?? [], limit, state.nextRef, url);
  state.nextRef += refs.size;
  state.refs = refs;
  state.url = url;
  return { url, title: target.getTitle(), outline: text, truncated };
}

// The ref's element on the page it was read from, or nothing if that page is gone.
export function liveRef(
  target: InspectTarget,
  state: InspectState,
  ref: string,
  origin?: string
): AxRef | undefined {
  const entry = state.refs.get(ref);
  const url = target.getURL();
  if (!entry || state.url !== url) return undefined;
  // The renderer checked the user's setting for this origin; main makes sure
  // the page is still on it.
  if (origin !== undefined && new URL(url).origin !== origin) return undefined;
  return entry;
}

/**
 * Scrolls to the element and draws Chromium's highlight over it. It stays up
 * until clearHighlight, the next highlight or a navigation. Throws if it's gone.
 */
export async function highlight(
  target: InspectTarget,
  state: InspectState,
  backendNodeId: number,
  config: Record<string, unknown> = HIGHLIGHT,
  clears = state.clears
): Promise<void> {
  ensureAttached(target);
  await target.debugger.sendCommand('DOM.scrollIntoViewIfNeeded', { backendNodeId });
  // Chromium's order: the overlay needs the DOM agent on first.
  await target.debugger.sendCommand('DOM.enable');
  await target.debugger.sendCommand('Overlay.enable');
  if (state.clears !== clears) return;
  await target.debugger.sendCommand('Overlay.highlightNode', {
    highlightConfig: config,
    backendNodeId,
  });
  state.highlighted = true;
  if (state.clears !== clears) await clearHighlight(target, state);
}

export async function pointAt(
  target: InspectTarget,
  state: InspectState,
  ref: string,
  origin?: string
): Promise<PointResult> {
  const clears = state.clears;
  const entry = liveRef(target, state, ref, origin);
  if (!entry) return { ok: false, reason: 'stale' };
  const generation = state.generation;
  try {
    await highlight(target, state, entry.backendId, HIGHLIGHT, clears);
  } catch (error) {
    return staleOrFailed(error, state.generation !== generation || target.isDestroyed());
  }
  return { ok: true };
}

/**
 * Finds a quoted passage on the page, scrolls to it and highlights it. The
 * search runs in a script world of Skink's own, so the page can't see it or
 * the passage, and it never runs on a page from a site other than `origin`.
 */
export async function pointAtPassage(
  target: InspectTarget,
  state: InspectState,
  passage: string,
  origin: string
): Promise<PassageResult> {
  if (originOf(target.getURL()) !== origin) return { ok: false, reason: 'stale' };
  const generation = state.generation;
  const clears = state.clears;
  const moved = () => state.generation !== generation || target.isDestroyed();
  try {
    ensureAttached(target);
    const { frameTree } = (await target.debugger.sendCommand('Page.getFrameTree')) as {
      frameTree: { frame: { id: string } };
    };
    const { executionContextId } = (await target.debugger.sendCommand('Page.createIsolatedWorld', {
      frameId: frameTree.frame.id,
      worldName: PASSAGE_WORLD,
    })) as { executionContextId: number };
    const { result } = (await target.debugger.sendCommand('Runtime.evaluate', {
      expression: findPassageScript(passage),
      contextId: executionContextId,
    })) as { result: { subtype?: string; objectId?: string } };
    if (!result.objectId || result.subtype !== 'node') {
      return moved() ? { ok: false, reason: 'stale' } : { ok: false, reason: 'notFound' };
    }
    try {
      const { node } = (await target.debugger.sendCommand('DOM.describeNode', {
        objectId: result.objectId,
      })) as { node: { backendNodeId: number } };
      if (moved()) return { ok: false, reason: 'stale' };
      await highlight(target, state, node.backendNodeId, PASSAGE_HIGHLIGHT, clears);
    } finally {
      await target.debugger
        .sendCommand('Runtime.releaseObject', { objectId: result.objectId })
        .catch(() => {});
    }
  } catch (error) {
    return staleOrFailed(error, moved());
  }
  return { ok: true };
}

function originOf(url: string): string | null {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}
