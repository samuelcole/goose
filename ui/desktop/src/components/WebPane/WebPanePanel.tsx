import { ArrowLeft, RotateCw, ShieldOff, Square, X } from 'lucide-react';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import {
  getWebPane,
  subscribeToWebPanes,
  closeWebPane,
  openWebPaneByUser,
} from '../../acp/webPane';
import { getPageActivity, stopPageCalls, subscribeToPageActivity } from '../../acp/pagesRegistry';
import {
  answerBanner,
  getBanner,
  getGrantPrompt,
  revokeGrant,
  hasGrant,
  subscribeToGrants,
} from '../../acp/pageGrants';
import { defineMessages, useIntl } from '../../i18n';
import { Button } from '../ui/button';
import { useNavigationContextSafe } from '../Layout/NavigationContext';
import { setWebPaneSlot } from './WebPaneHost';
import { addressToUrl } from './address';
import { ApprovalPromptDialog, LevelBadge, LevelStrip } from './ActingControls';
import { AgentGrantPrompt } from './AgentGrantPrompt';
import { SiteToolsButton, SiteToolsStrip } from './SiteToolsBench';

const i18n = defineMessages({
  back: { id: 'webPane.back', defaultMessage: 'Back' },
  reload: { id: 'webPane.reload', defaultMessage: 'Reload' },
  close: { id: 'webPane.close', defaultMessage: 'Close web pane' },
  promptTitle: {
    id: 'webPane.promptUseTitle',
    defaultMessage: 'Let the agent use what {origin} offers?',
  },
  promptSession: { id: 'webPane.promptSession', defaultMessage: 'This session' },
  promptAlways: { id: 'webPane.promptAlways', defaultMessage: 'Always' },
  promptNo: { id: 'webPane.promptNo', defaultMessage: 'No' },
  bannerOffer: {
    id: 'webPane.bannerOffer',
    defaultMessage: '{origin} offers tools to the agent. Allow?',
  },
  bannerSession: { id: 'webPane.bannerSession', defaultMessage: 'This session' },
  bannerAlways: { id: 'webPane.bannerAlways', defaultMessage: 'Always' },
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

function useGrantPrompt() {
  return useSyncExternalStore(subscribeToGrants, getGrantPrompt);
}

function useBanner(sessionId: string) {
  return useSyncExternalStore(subscribeToGrants, () => getBanner(sessionId));
}

function useHasGrant(sessionId: string, origin: string | undefined) {
  return useSyncExternalStore(subscribeToGrants, () => !!origin && hasGrant(sessionId, origin));
}

export function WebPaneOriginPrompt({ sessionId }: { sessionId: string }) {
  const intl = useIntl();
  const prompt = useGrantPrompt();
  if (!prompt || prompt.sessionId !== sessionId)
    return (
      <>
        <AgentGrantPrompt sessionId={sessionId} />
        <ApprovalPromptDialog sessionId={sessionId} />
      </>
    );
  // A site asking to use your agent waits behind the site-access question,
  // still mounted, so it shows the moment that one is answered.
  return (
    <>
      <AgentGrantPrompt sessionId={sessionId} />
      <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/40">
        <div className="w-full max-w-sm rounded-lg bg-background-primary p-4 shadow-lg">
          <p className="text-sm text-text-primary">
            {intl.formatMessage(i18n.promptTitle, { origin: prompt.origin })}
          </p>
          <div className="mt-4 flex justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={() => prompt.answer('no')}>
              {intl.formatMessage(i18n.promptNo)}
            </Button>
            <Button variant="secondary" size="sm" onClick={() => prompt.answer('always')}>
              {intl.formatMessage(i18n.promptAlways)}
            </Button>
            <Button size="sm" onClick={() => prompt.answer('session')}>
              {intl.formatMessage(i18n.promptSession)}
            </Button>
          </div>
        </div>
      </div>
    </>
  );
}

function OriginOfferBanner({ sessionId }: { sessionId: string }) {
  const intl = useIntl();
  const banner = useBanner(sessionId);
  if (!banner) return null;
  return (
    <div className="flex items-center justify-between gap-2 border-b border-border-primary bg-background-secondary px-3 py-1.5 text-xs text-text-secondary">
      <span className="truncate">
        {intl.formatMessage(i18n.bannerOffer, { origin: banner.origin })}
      </span>
      <div className="flex shrink-0 gap-2">
        <button className="underline" onClick={() => answerBanner(sessionId, 'session')}>
          {intl.formatMessage(i18n.bannerSession)}
        </button>
        <button className="underline" onClick={() => answerBanner(sessionId, 'always')}>
          {intl.formatMessage(i18n.bannerAlways)}
        </button>
      </div>
    </div>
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
      <OriginOfferBanner sessionId={sessionId} />
      <div ref={bodyRef} className="min-h-0 flex-1" data-testid="web-pane-body" />
    </div>
  );
}
