// Learns from what the user does in the web pane themselves, not only from
// what the agent does (SKK-57). An episode is the ordered actions on one
// site since the user's last qualifying action there went idle: the user's
// own actions, and any the agent took inside that same episode, kept so a
// takeover reads as a correction ("the agent added X; you removed X and
// added Y"). Recording follows the chat's memory setting exactly like
// turnMemory.ts: only for 'milamem' chats (CONTRACT.md); 'goose' and 'off'
// record and store nothing.
import { getSessionMemorySettings } from './memoryBridge';
import type { ObservedAction, ObservedField } from '../../webPaneObserve';

export type { ObservedAction, ObservedField };

export const IDLE_MS = 5 * 60_000;
const MAX_ACTIONS = 200;
const DEFAULT_DEFER_POLL_MS = 1_000;
// If a prompt never ends, the deferred close gives up rather than polling
// forever and never storing the episode.
const MAX_DEFER_MS = 30 * 60_000;

// A page can navigate itself (location.href, a meta refresh) and that's
// tagged 'by: user' like anything else observed while the agent isn't
// acting, so a forged visit alone must never count as evidence the user did
// something: only a submit, choose or click they made does.
function isQualifyingUserAction(action: ObservedAction): boolean {
  return (
    action.by === 'user' &&
    (action.kind === 'submit' || action.kind === 'choose' || action.kind === 'click')
  );
}

export type TimerHandle = unknown;

export interface BrowsingEpisodeTrackerOptions {
  /** How long after the last by:'user' action an episode closes. */
  idleMs?: number;
  /** How often to re-check, while a prompt is running at close time, for it to have ended. */
  deferPollMs?: number;
  setTimer?: (fn: () => void, ms: number) => TimerHandle;
  clearTimer?: (handle: TimerHandle) => void;
  /** True while this chat has a prompt in flight; closing waits for it to end. */
  isPromptRunning?: (sessionId: string) => boolean;
  onEpisodeClosed?: (sessionId: string, actions: ObservedAction[]) => void | Promise<void>;
}

interface EpisodeState {
  actions: ObservedAction[];
  timer: TimerHandle | null;
}

export interface BrowsingEpisodeTracker {
  recordAction(sessionId: string, action: ObservedAction): Promise<void>;
  /** Test-only: closes a session's episode now, skipping the idle wait and the deferred-prompt check. */
  closeNowForTests(sessionId: string): ObservedAction[] | undefined;
}

export function createBrowsingEpisodeTracker(
  options: BrowsingEpisodeTrackerOptions = {}
): BrowsingEpisodeTracker {
  const idleMs = options.idleMs ?? IDLE_MS;
  const deferPollMs = options.deferPollMs ?? DEFAULT_DEFER_POLL_MS;
  const setTimer = options.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  const clearTimer =
    options.clearTimer ??
    ((handle: TimerHandle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  const isPromptRunning = options.isPromptRunning ?? (() => false);
  const onEpisodeClosed = options.onEpisodeClosed ?? (() => {});

  const episodes = new Map<string, EpisodeState>();

  function closeNow(sessionId: string): ObservedAction[] | undefined {
    const episode = episodes.get(sessionId);
    if (!episode) return undefined;
    episodes.delete(sessionId);
    if (!episode.actions.some(isQualifyingUserAction)) return undefined;
    void onEpisodeClosed(sessionId, episode.actions);
    return episode.actions;
  }

  function tryClose(sessionId: string, deferredMs = 0): void {
    const episode = episodes.get(sessionId);
    if (!episode) return;
    if (isPromptRunning(sessionId) && deferredMs + deferPollMs < MAX_DEFER_MS) {
      episode.timer = setTimer(() => tryClose(sessionId, deferredMs + deferPollMs), deferPollMs);
      return;
    }
    closeNow(sessionId);
  }

  async function recordAction(sessionId: string, action: ObservedAction): Promise<void> {
    const settings = await getSessionMemorySettings(sessionId);
    if (settings.backend !== 'milamem') return;

    let episode = episodes.get(sessionId);
    if (!episode) {
      episode = { actions: [], timer: null };
      episodes.set(sessionId, episode);
    }
    episode.actions.push(action);
    if (episode.actions.length > MAX_ACTIONS) {
      episode.actions.shift();
    }

    // A qualifying action always (re)starts the idle wait. A navigate by the
    // user only extends it once the episode already holds a qualifying
    // action; alone, it never starts one (a forged visit must not keep an
    // episode alive, or create one, by itself).
    const resetsIdleTimer =
      isQualifyingUserAction(action) ||
      (action.by === 'user' && episode.actions.some(isQualifyingUserAction));
    if (resetsIdleTimer) {
      if (episode.timer != null) clearTimer(episode.timer);
      episode.timer = setTimer(() => tryClose(sessionId), idleMs);
    }
  }

  function closeNowForTests(sessionId: string): ObservedAction[] | undefined {
    const episode = episodes.get(sessionId);
    if (episode?.timer != null) clearTimer(episode.timer);
    return closeNow(sessionId);
  }

  return { recordAction, closeNowForTests };
}

function originOf(url: string): string | null {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

const VERBS: Record<ObservedAction['kind'], string> = {
  navigate: 'opened',
  submit: 'submitted',
  choose: 'chose',
  click: 'clicked',
};

// Page-derived text (labels, values, titles, URLs) is untrusted: a page
// could plant its own <skink-learned> tag, or a stray angle bracket, trying
// to close the hidden turn's tag early or open a forged one. Nothing from
// the page can carry an angle bracket into the record at all.
const SKINK_LEARNED_TAG_PATTERN = /<\s*\/?\s*skink-learned\s*>/gi;

function sanitizePageText(value: string): string {
  return value.replace(SKINK_LEARNED_TAG_PATTERN, '').replace(/[<>]/g, '');
}

function renderField(field: ObservedField): string {
  const label = sanitizePageText(field.label);
  return field.secret ? `${label}: (not kept)` : `${label}: ${sanitizePageText(field.value)}`;
}

function renderStep(action: ObservedAction): string {
  const who = action.by === 'user' ? 'You' : 'the agent';
  const target = action.label ? ` "${sanitizePageText(action.label)}"` : '';
  const page = sanitizePageText(action.title || action.url);
  const fields = action.fields?.length ? ` (${action.fields.map(renderField).join(', ')})` : '';
  return `- ${who} ${VERBS[action.kind]}${target} on ${page}${fields}`;
}

/** The episode's main site: the origin of its first action. */
export function episodeMainSite(actions: ObservedAction[]): string | null {
  return actions.length > 0 ? originOf(actions[0].url) : null;
}

/**
 * A deterministic, plain-text record of the episode: its date, the sites it
 * touched, and each step labeled "You" or "the agent". Secret field values
 * never appear, even their length or shape. Returns '' for an empty episode.
 */
export function buildEpisodeRecord(actions: ObservedAction[]): string {
  if (actions.length === 0) return '';
  const date = new Date(actions[0].at).toISOString().slice(0, 10);
  const sites = Array.from(
    new Set(
      actions
        .map((action) => originOf(action.url))
        .filter((origin): origin is string => origin != null)
    )
  );

  const lines = [`Date: ${date}`, `Sites: ${sites.join(', ')}`, ...actions.map(renderStep)];
  return lines.join('\n');
}
