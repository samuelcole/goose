// The user's side of acting levels (distro/web-panes.md, "Acting levels"): the
// question when the agent wants to act or move up, and the level beside the pane.
import { useSyncExternalStore } from 'react';
import { getApprovalPrompt, subscribeToApprovals } from '../../acp/actionGate';
import {
  ceilingFor,
  changeLevel,
  currentLevel,
  getActingPrefs,
  setOriginPrefs,
  subscribeToLevels,
  type ActingLevel,
} from '../../acp/siteLevels';
import { defineMessages, useIntl } from '../../i18n';
import { Button } from '../ui/button';

const i18n = defineMessages({
  level1: { id: 'acting.level1', defaultMessage: 'Only guide me' },
  level2: { id: 'acting.level2', defaultMessage: 'Point at things' },
  level3: { id: 'acting.level3', defaultMessage: 'Act with my OK' },
  level4: { id: 'acting.level4', defaultMessage: 'Just do it' },
  actionsTitle: {
    id: 'acting.actionsTitle',
    defaultMessage: 'Your agent wants to do this on {origin}:',
  },
  destructive: {
    id: 'acting.destructive',
    defaultMessage: 'May pay, post, send or delete: always asks',
  },
  yourTool: {
    id: 'acting.yourTool',
    defaultMessage: 'A tool your agent made for this site. In its words:',
  },
  moveUpTitle: {
    id: 'acting.moveUpTitle',
    defaultMessage: 'Your agent wants to do more on {origin}, from “{from}” to “{to}”:',
  },
  yes: { id: 'acting.yes', defaultMessage: 'Yes' },
  no: { id: 'acting.no', defaultMessage: 'No' },
  talk: { id: 'acting.talk', defaultMessage: "Let's talk" },
  hereNow: { id: 'acting.hereNow', defaultMessage: 'Here, right now' },
  siteCeiling: { id: 'acting.siteCeiling', defaultMessage: 'Most this site may use' },
  useOverall: { id: 'acting.useOverall', defaultMessage: 'Same as overall ({level})' },
});

const LEVELS: ActingLevel[] = [1, 2, 3, 4];

export function useLevelLabel(): (level: ActingLevel) => string {
  const intl = useIntl();
  const messages = { 1: i18n.level1, 2: i18n.level2, 3: i18n.level3, 4: i18n.level4 };
  return (level) => intl.formatMessage(messages[level]);
}

function useApprovalPrompt(sessionId: string) {
  return useSyncExternalStore(subscribeToApprovals, () => getApprovalPrompt(sessionId));
}

function formatArgs(args: Record<string, unknown>): string {
  const text = JSON.stringify(args, null, 2);
  return text.length > 2000 ? `${text.slice(0, 2000)}…` : text;
}

export function ApprovalPromptDialog({ sessionId }: { sessionId: string }) {
  const intl = useIntl();
  const label = useLevelLabel();
  const prompt = useApprovalPrompt(sessionId);
  if (!prompt) return null;
  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/40">
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="acting-approval-title"
        className="w-full max-w-md rounded-lg bg-background-primary p-4 shadow-lg"
        data-testid="acting-approval"
      >
        {prompt.kind === 'actions' ? (
          <>
            <p id="acting-approval-title" className="text-sm text-text-primary">
              {intl.formatMessage(i18n.actionsTitle, { origin: prompt.origin })}
            </p>
            <ol className="mt-3 max-h-80 space-y-2 overflow-y-auto">
              {prompt.actions.map((action, index) => (
                <li key={index} className="rounded-md border border-border-primary p-2">
                  <div className="text-sm font-medium text-text-primary">{action.tool}</div>
                  {action.yours && (
                    <div
                      className="mt-1 text-xs text-text-secondary"
                      data-testid="acting-your-tool"
                    >
                      {intl.formatMessage(i18n.yourTool)}{' '}
                      <span className="italic text-text-primary">“{action.description}”</span>
                    </div>
                  )}
                  {action.destructive && (
                    <div className="text-xs text-amber-600 dark:text-amber-400">
                      {intl.formatMessage(i18n.destructive)}
                    </div>
                  )}
                  <pre className="mt-1 whitespace-pre-wrap break-words text-xs text-text-secondary">
                    {formatArgs(action.args)}
                  </pre>
                </li>
              ))}
            </ol>
          </>
        ) : (
          <>
            <p id="acting-approval-title" className="text-sm text-text-primary">
              {intl.formatMessage(i18n.moveUpTitle, {
                from: label(prompt.from),
                to: label(prompt.to),
                origin: prompt.origin,
              })}
            </p>
            <p className="mt-2 text-sm italic text-text-primary">“{prompt.reason}”</p>
          </>
        )}
        <div className="mt-4 flex justify-end gap-2">
          <Button variant="ghost" size="sm" onClick={() => prompt.answer('talk')}>
            {intl.formatMessage(i18n.talk)}
          </Button>
          <Button variant="secondary" size="sm" autoFocus onClick={() => prompt.answer('no')}>
            {intl.formatMessage(i18n.no)}
          </Button>
          <Button size="sm" onClick={() => prompt.answer('yes')}>
            {intl.formatMessage(i18n.yes)}
          </Button>
        </div>
      </div>
    </div>
  );
}

function useSiteLevel(sessionId: string, origin: string) {
  const level = useSyncExternalStore(subscribeToLevels, () => currentLevel(sessionId, origin));
  const ceiling = useSyncExternalStore(subscribeToLevels, () => ceilingFor(origin));
  return { level, ceiling };
}

/** Always beside the pane: where the agent is on this site, and the user's ceiling. */
export function LevelBadge({
  sessionId,
  origin,
  open,
  onToggle,
}: {
  sessionId: string;
  origin: string;
  open: boolean;
  onToggle: () => void;
}) {
  const intl = useIntl();
  const label = useLevelLabel();
  const { level, ceiling } = useSiteLevel(sessionId, origin);
  return (
    <button
      title={`${intl.formatMessage(i18n.siteCeiling)}: ${label(ceiling)}`}
      className="no-drag shrink-0 rounded-full bg-background-secondary px-2.5 py-1 text-xs text-text-primary hover:bg-black/10 dark:hover:bg-white/10"
      aria-expanded={open}
      onClick={onToggle}
      data-testid="acting-level"
    >
      {label(level)}
    </button>
  );
}

export function LevelStrip({ sessionId, origin }: { sessionId: string; origin: string }) {
  const intl = useIntl();
  const label = useLevelLabel();
  const prefs = useSyncExternalStore(subscribeToLevels, getActingPrefs);
  const { level, ceiling } = useSiteLevel(sessionId, origin);
  const own = prefs.origins[origin];
  const select =
    'rounded-md border border-border-primary bg-background-primary px-1 py-0.5 text-xs text-text-primary';
  return (
    <div
      className="flex flex-wrap items-center gap-4 border-b border-border-primary bg-background-secondary px-3 py-2 text-xs text-text-secondary"
      data-testid="acting-level-strip"
    >
      <label className="flex items-center gap-2">
        {intl.formatMessage(i18n.hereNow)}
        <select
          className={select}
          value={level}
          onChange={(event) =>
            changeLevel(sessionId, origin, Number(event.target.value) as ActingLevel, 'user')
          }
        >
          {LEVELS.filter((option) => option <= ceiling).map((option) => (
            <option key={option} value={option}>
              {label(option)}
            </option>
          ))}
        </select>
      </label>
      <label className="flex items-center gap-2">
        {intl.formatMessage(i18n.siteCeiling)}
        <select
          className={select}
          value={own ? own.ceiling : 'overall'}
          onChange={(event) => {
            const value = event.target.value;
            setOriginPrefs(
              origin,
              value === 'overall'
                ? null
                : {
                    ceiling: Number(value) as ActingLevel,
                    askBeforeRaising: own?.askBeforeRaising ?? prefs.askBeforeRaising,
                  }
            );
          }}
        >
          <option value="overall">
            {intl.formatMessage(i18n.useOverall, { level: label(prefs.ceiling) })}
          </option>
          {LEVELS.map((option) => (
            <option key={option} value={option}>
              {label(option)}
            </option>
          ))}
        </select>
      </label>
    </div>
  );
}
