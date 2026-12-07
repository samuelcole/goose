// Learns from what the user does in the web pane themselves, not only from
// what the agent does (SKK-57). An episode is the ordered actions on one
// site since the user's last action there went idle: the user's own
// actions, and any the agent took inside that same episode, kept so a
// takeover reads as a correction ("the agent added X; you removed X and
// added Y"). Recording follows the chat's memory setting exactly like
// turnMemory.ts: only for 'milamem' chats (CONTRACT.md); 'goose' and 'off'
// record and store nothing.
import { getSessionMemorySettings } from './memoryBridge';

export interface ObservedField {
  label: string;
  value: string;
  secret?: true;
}

export interface ObservedAction {
  kind: 'navigate' | 'submit' | 'choose' | 'click';
  by: 'user' | 'agent';
  at: number;
  url: string;
  title: string;
  label?: string;
  fields?: ObservedField[];
}

export const IDLE_MS = 5 * 60_000;
const MAX_ACTIONS = 200;
const DEFAULT_DEFER_POLL_MS = 1_000;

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
    if (!episode.actions.some((action) => action.by === 'user')) return undefined;
    void onEpisodeClosed(sessionId, episode.actions);
    return episode.actions;
  }

  function tryClose(sessionId: string): void {
    const episode = episodes.get(sessionId);
    if (!episode) return;
    if (isPromptRunning(sessionId)) {
      episode.timer = setTimer(() => tryClose(sessionId), deferPollMs);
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

    if (action.by === 'user') {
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

function renderField(field: ObservedField): string {
  return field.secret ? `${field.label}: (not kept)` : `${field.label}: ${field.value}`;
}

function renderStep(action: ObservedAction): string {
  const who = action.by === 'user' ? 'You' : 'the agent';
  const target = action.label ? ` "${action.label}"` : '';
  const page = action.title || action.url;
  const fields = action.fields?.length
    ? ` (${action.fields.map(renderField).join(', ')})`
    : '';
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
    new Set(actions.map((action) => originOf(action.url)).filter((origin): origin is string => origin != null))
  );

  const lines = [`Date: ${date}`, `Sites: ${sites.join(', ')}`, ...actions.map(renderStep)];
  return lines.join('\n');
}
