import { ArrowLeft, MessageCircleQuestion, RotateCw, ShieldOff, Square, X } from 'lucide-react';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import {
  getWebPane,
  subscribeToWebPanes,
  closeWebPane,
  openWebPaneByUser,
} from '../../acp/webPane';
import { getPageActivity, stopPageCalls, subscribeToPageActivity } from '../../acp/pagesRegistry';
import { revokeGrant, hasGrant, subscribeToGrants } from '../../acp/pageGrants';
import { agentMayDrivePane, canHandPaneBack, subscribeToPaneControl } from '../../acp/paneControl';
import { handPaneBackToAgent } from '../../acp/handPaneBack';
import { currentLevel, subscribeToLevels } from '../../acp/siteLevels';
import { defineMessages, useIntl } from '../../i18n';
import { useNavigationContextSafe } from '../Layout/NavigationContext';
import { setWebPaneSlot } from './WebPaneHost';
import { addressToUrl } from './address';
import { LevelBadge, LevelStrip } from './ActingControls';
import { useHasPendingQuestion } from '../PendingQuestions/PendingQuestions';
import { SiteToolsButton, SiteToolsStrip } from './SiteToolsBench';

const i18n = defineMessages({
  back: { id: 'webPane.back', defaultMessage: 'Back' },
  reload: { id: 'webPane.reload', defaultMessage: 'Reload' },
  close: { id: 'webPane.close', defaultMessage: 'Close web pane' },
  questionPointer: { id: 'webPane.questionPointer', defaultMessage: 'Answer in the chat' },
  revoke: { id: 'webPane.revoke', defaultMessage: 'Revoke access' },
  activity: { id: 'webPane.activity', defaultMessage: 'Agent: {tool}' },
  activityMore: { id: 'webPane.activityMore', defaultMessage: 'Agent: {tool} and {count} more' },
  activityYours: { id: 'webPane.activityYours', defaultMessage: 'Agent: its own tool {tool}' },
  activityByUser: { id: 'webPane.activityByUser', defaultMessage: 'You ran {tool}' },
  requestRead: { id: 'webPane.requestRead', defaultMessage: 'while it runs: reading {host}{path}' },
  requestSend: {
    id: 'webPane.requestSend',
    defaultMessage: 'while it runs: sending to {host}{path}',
  },
  tookOver: { id: 'webPane.tookOver', defaultMessage: 'You took over' },
  handBack: { id: 'webPane.handBack', defaultMessage: 'Hand back' },
  handBackTitle: {
    id: 'webPane.handBackTitle',
    defaultMessage: 'Let the agent use the page again',
  },
  stop: { id: 'webPane.stop', defaultMessage: 'Stop the agent' },
  address: { id: 'webPane.address', defaultMessage: 'Address' },
  loading: { id: 'webPane.loading', defaultMessage: 'Loading the page' },
  addressPlaceholder: { id: 'webPane.addressPlaceholder', defaultMessage: 'Enter a web address' },
  addressInvalid: {
    id: 'webPane.addressInvalid',
    defaultMessage: 'Only web addresses (http and https) open here',
  },
});

export function useWebPane(sessionId: string) {
  return useSyncExternalStore(subscribeToWebPanes, () => getWebPane(sessionId));
}

function usePageActivity(sessionId: string) {
  return useSyncExternalStore(subscribeToPageActivity, () => getPageActivity(sessionId));
}

// The frame shows only where the agent acts: at "Shows me how" and "Points at
// things" it never takes control of the pane.
function useAgentActsOn(sessionId: string, origin: string | undefined) {
  return useSyncExternalStore(
    subscribeToLevels,
    () => !!origin && currentLevel(sessionId, origin) >= 3
  );
}

function useAgentDrivesPane(sessionId: string, origin: string | undefined) {
  const mayDrive = useSyncExternalStore(subscribeToPaneControl, () => agentMayDrivePane(sessionId));
  return useAgentActsOn(sessionId, origin) && mayDrive;
}

// Offered once the user takes the pane mid-turn, where the agent acts: quiet,
// in the toolbar, so the page under the user doesn't move.
// Matches the frame's duration-500, so the pill and the frame change together.
// Both ways are animations: an opacity transition loses to a running fade-in.
const HAND_BACK_FADE_MS = 500;

function HandBack({ sessionId, origin }: { sessionId: string; origin: string | undefined }) {
  const intl = useIntl();
  const canHandBack = useSyncExternalStore(subscribeToPaneControl, () =>
    canHandPaneBack(sessionId)
  );
  const offered = useAgentActsOn(sessionId, origin) && canHandBack;
  // Stays mounted while it fades out, but can't be pressed then.
  const [shown, setShown] = useState(offered);
  useEffect(() => {
    if (offered) {
      setShown(true);
      return;
    }
    const timer = setTimeout(() => setShown(false), HAND_BACK_FADE_MS);
    return () => clearTimeout(timer);
  }, [offered]);
  if (!offered && !shown) return null;
  return (
    <div
      className={`flex shrink-0 items-center gap-1 rounded-full bg-background-secondary py-0.5 pl-2.5 pr-0.5 text-xs text-text-secondary duration-500 ${offered ? 'animate-in fade-in' : 'pointer-events-none animate-out fade-out fill-mode-forwards'}`}
      aria-hidden={!offered}
      data-testid="web-pane-hand-back"
    >
      <span>{intl.formatMessage(i18n.tookOver)}</span>
      <button
        className="no-drag rounded-full px-2 py-1 text-text-primary hover:bg-black/10 dark:hover:bg-white/10"
        onClick={() => void handPaneBackToAgent(sessionId)}
        disabled={!offered}
        title={intl.formatMessage(i18n.handBackTitle)}
      >
        {intl.formatMessage(i18n.handBack)}
      </button>
    </div>
  );
}

function useHasGrant(sessionId: string, origin: string | undefined) {
  return useSyncExternalStore(subscribeToGrants, () => !!origin && hasGrant(sessionId, origin));
}

// The question itself is asked in the chat; the pane only points there.
function QuestionPointer({ sessionId }: { sessionId: string }) {
  const intl = useIntl();
  if (!useHasPendingQuestion(sessionId)) return null;
  const label = intl.formatMessage(i18n.questionPointer);
  const show = () => {
    const questions = document.querySelector<HTMLElement>(
      `[data-pending-questions="${window.CSS.escape(sessionId)}"]`
    );
    questions?.scrollIntoView({ block: 'nearest' });
    questions?.querySelector<HTMLElement>('button')?.focus();
  };
  return (
    <button
      className="no-drag shrink-0 rounded-full bg-blue-500 p-1.5 text-white hover:bg-blue-600"
      onClick={show}
      title={label}
      aria-label={label}
      data-testid="web-pane-question-pointer"
    >
      <MessageCircleQuestion size={16} />
    </button>
  );
}

function originOf(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    return new URL(url).origin;
  } catch {
    return undefined;
  }
}

// The page needs the room, so the app's sidebar folds away while the chat in
// view has a page open. Every open chat stays mounted and they share one
// sidebar, so the fold has a single owner: switching between chats with pages
// hands it over, and the sidebar comes back only when no chat in view still
// wants it folded, and only if a page folded it and the user hasn't reopened
// it since.
const sidebarFold = { folded: false, owner: null as string | null };

function releaseSidebarFold(sessionId: string, setNavExpanded: (expanded: boolean) => void) {
  if (sidebarFold.owner !== sessionId) return;
  sidebarFold.owner = null;
  // Another chat may take the fold over later in this same commit.
  window.queueMicrotask(() => {
    if (sidebarFold.folded && sidebarFold.owner === null) {
      sidebarFold.folded = false;
      setNavExpanded(true);
    }
  });
}

function useFoldSidebarWhileOpen(sessionId: string, wantsFold: boolean) {
  const nav = useNavigationContextSafe();
  const setNavExpanded = nav?.setIsNavExpanded;
  const navExpanded = nav?.isNavExpanded ?? false;
  const navExpandedRef = useRef(navExpanded);
  navExpandedRef.current = navExpanded;
  const wasNavExpanded = useRef(navExpanded);

  useEffect(() => {
    if (!setNavExpanded) return;
    if (wantsFold) {
      if (sidebarFold.folded) {
        sidebarFold.owner = sessionId;
      } else if (navExpandedRef.current) {
        sidebarFold.folded = true;
        sidebarFold.owner = sessionId;
        setNavExpanded(false);
        // The fold is temporary: keep the user's saved preference, so a reload
        // or crash with a page open doesn't leave the sidebar folded for good.
        localStorage.setItem('navigation_expanded', 'true');
      }
    } else {
      releaseSidebarFold(sessionId, setNavExpanded);
    }
  }, [sessionId, wantsFold, setNavExpanded]);

  // The user reopened the sidebar while the page folded it: from here the
  // sidebar is theirs, and closing the page leaves it as they last set it.
  useEffect(() => {
    const reopened = navExpanded && !wasNavExpanded.current;
    wasNavExpanded.current = navExpanded;
    if (reopened && sidebarFold.folded && sidebarFold.owner === sessionId) {
      sidebarFold.folded = false;
      sidebarFold.owner = null;
    }
  }, [navExpanded, sessionId]);

  useEffect(() => {
    if (!setNavExpanded) return;
    return () => releaseSidebarFold(sessionId, setNavExpanded);
  }, [sessionId, setNavExpanded]);
}

export function resetSidebarFoldForTests() {
  sidebarFold.folded = false;
  sidebarFold.owner = null;
}

function AgentActivity({ sessionId, onStop }: { sessionId: string; onStop: () => void }) {
  const intl = useIntl();
  const activity = usePageActivity(sessionId);
  if (activity.length === 0) return null;
  const latest = activity[activity.length - 1];
  const base =
    activity.length > 1
      ? intl.formatMessage(i18n.activityMore, { tool: latest.tool, count: activity.length - 1 })
      : latest.byUser
        ? intl.formatMessage(i18n.activityByUser, { tool: latest.tool })
        : latest.yours
          ? intl.formatMessage(i18n.activityYours, { tool: latest.tool })
          : intl.formatMessage(i18n.activity, { tool: latest.tool });
  // Each request the page makes while one of the agent's own tools runs: the
  // tool's, and any of the page's own that land at the same moment.
  const request = latest.request
    ? intl.formatMessage(latest.request.kind === 'send' ? i18n.requestSend : i18n.requestRead, {
        host: latest.request.host,
        path: latest.request.path,
      })
    : undefined;
  const label = request ? `${base} · ${request}` : base;
  // Cancel the turn before failing the page calls, so the agent doesn't see a
  // failed call and act again before the cancellation reaches it.
  const stop = () => {
    // A run the user started has no turn behind it to cancel.
    if (activity.some((call) => !call.byUser)) onStop();
    stopPageCalls(sessionId);
  };
  return (
    <div
      role="status"
      className="flex min-w-0 shrink items-center gap-1.5 rounded-full bg-background-secondary py-0.5 pl-2.5 pr-0.5 text-xs text-text-primary"
      data-testid="web-pane-activity"
    >
      <span className="size-2 shrink-0 animate-pulse rounded-full bg-blue-500" />
      <span className="max-w-[16rem] truncate" title={label} data-testid="web-pane-activity-label">
        {label}
      </span>
      <button
        className="no-drag flex shrink-0 items-center gap-1 rounded-full px-2 py-1 hover:bg-black/10 dark:hover:bg-white/10"
        onClick={stop}
        title={intl.formatMessage(i18n.stop)}
        aria-label={intl.formatMessage(i18n.stop)}
        data-testid="web-pane-stop"
      >
        <Square size={10} className="fill-current" />
      </button>
    </div>
  );
}

// What the user types is theirs until they go or press Escape; otherwise the
// field follows the page.
function AddressField({
  sessionId,
  url,
  title,
}: {
  sessionId: string;
  url: string;
  title: string;
}) {
  const intl = useIntl();
  const [draft, setDraft] = useState<string | null>(null);
  const [invalid, setInvalid] = useState(false);
  const reset = (input: HTMLInputElement) => {
    setDraft(null);
    setInvalid(false);
    input.blur();
  };
  return (
    <input
      type="text"
      className={`no-drag h-8 min-w-0 flex-1 rounded-md border bg-background-secondary px-2 text-sm text-text-primary outline-none focus:border-border-primary ${
        invalid ? 'border-red-500 focus:border-red-500' : 'border-transparent'
      }`}
      value={draft ?? url}
      title={invalid ? intl.formatMessage(i18n.addressInvalid) : title || url}
      placeholder={intl.formatMessage(i18n.addressPlaceholder)}
      aria-label={intl.formatMessage(i18n.address)}
      aria-invalid={invalid}
      spellCheck={false}
      autoCapitalize="off"
      autoCorrect="off"
      autoFocus={url === ''}
      data-testid="web-pane-address"
      onFocus={(event) => event.currentTarget.select()}
      onChange={(event) => {
        setDraft(event.target.value);
        setInvalid(false);
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          reset(event.currentTarget);
          return;
        }
        if (event.key !== 'Enter') return;
        const next = addressToUrl(event.currentTarget.value);
        if (!next) {
          setInvalid(true);
          return;
        }
        reset(event.currentTarget);
        void openWebPaneByUser(sessionId, next);
      }}
    />
  );
}

export default function WebPanePanel({
  sessionId,
  isActive,
  onStop,
}: {
  sessionId: string;
  isActive: boolean;
  onStop: () => void;
}) {
  const intl = useIntl();
  const pane = useWebPane(sessionId);
  const [levelsOpen, setLevelsOpen] = useState(false);
  const [toolsOpen, setToolsOpen] = useState(false);
  const bodyRef = useRef<HTMLDivElement>(null);
  const isOpen = pane !== undefined;
  useFoldSidebarWhileOpen(sessionId, isOpen && isActive);
  const origin = originOf(pane?.url);
  const originGranted = useHasGrant(sessionId, origin);
  const agentDrives = useAgentDrivesPane(sessionId, origin);

  useEffect(() => {
    const body = bodyRef.current;
    if (!isOpen || !body) return;
    setWebPaneSlot(sessionId, body);
    return () => setWebPaneSlot(sessionId, null);
  }, [sessionId, isOpen]);

  if (!pane) return null;

  const button =
    'no-drag rounded-md p-1.5 text-text-secondary hover:bg-black/10 hover:text-text-primary disabled:opacity-40 dark:hover:bg-white/10';

  return (
    <div className="flex h-full min-w-0 flex-1 flex-col border-l border-border-primary bg-background-primary">
      {/* Above the window's titlebar drag strip (z-50), which would otherwise take the
          clicks meant for these buttons. */}
      <div className="relative z-[60] flex h-12 shrink-0 items-center gap-1 border-b border-border-primary px-2">
        <button
          className={button}
          disabled={!pane.canGoBack || pane.url === ''}
          onClick={() => void window.electron.webPane.navigate(sessionId, 'back')}
          title={intl.formatMessage(i18n.back)}
          aria-label={intl.formatMessage(i18n.back)}
        >
          <ArrowLeft size={16} />
        </button>
        <button
          className={button}
          disabled={pane.url === ''}
          onClick={() => void window.electron.webPane.navigate(sessionId, 'reload')}
          title={intl.formatMessage(i18n.reload)}
          aria-label={intl.formatMessage(i18n.reload)}
        >
          <RotateCw size={16} />
        </button>
        <AddressField sessionId={sessionId} url={pane.url} title={pane.title} />
        <AgentActivity sessionId={sessionId} onStop={onStop} />
        <HandBack sessionId={sessionId} origin={origin} />
        <QuestionPointer sessionId={sessionId} />
        <SiteToolsButton
          sessionId={sessionId}
          open={toolsOpen}
          onToggle={() => setToolsOpen((open) => !open)}
        />
        {origin && (
          <LevelBadge
            sessionId={sessionId}
            origin={origin}
            open={levelsOpen}
            onToggle={() => setLevelsOpen((open) => !open)}
          />
        )}
        {origin && originGranted && (
          <button
            className={button}
            onClick={() => revokeGrant(origin)}
            title={intl.formatMessage(i18n.revoke)}
            aria-label={intl.formatMessage(i18n.revoke)}
            data-testid="web-pane-revoke"
          >
            <ShieldOff size={16} />
          </button>
        )}
        <button
          className={button}
          onClick={() => void closeWebPane({ sessionId })}
          title={intl.formatMessage(i18n.close)}
          aria-label={intl.formatMessage(i18n.close)}
          data-testid="web-pane-close"
        >
          <X size={16} />
        </button>
      </div>
      {pane.loading && (
        <div
          role="progressbar"
          aria-label={intl.formatMessage(i18n.loading)}
          className="h-0.5 shrink-0 animate-pulse bg-blue-500"
          data-testid="web-pane-loading"
        />
      )}
      {origin && levelsOpen && <LevelStrip sessionId={sessionId} origin={origin} />}
      {toolsOpen && <SiteToolsStrip sessionId={sessionId} currentOrigin={origin} />}
      {/* The page is drawn over the body, so the frame is a margin around it. */}
      <div
        className={`flex min-h-0 flex-1 p-0.5 transition-colors duration-500 ${
          agentDrives ? 'bg-blue-500' : 'bg-transparent'
        }`}
        data-testid="web-pane-frame"
        data-agent-driving={agentDrives}
      >
        <div ref={bodyRef} className="min-h-0 flex-1" data-testid="web-pane-body" />
      </div>
    </div>
  );
}
