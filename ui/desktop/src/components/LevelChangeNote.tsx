// Under the agent's set_site_level call in the chat: what changed, why, and an undo.
import { useSyncExternalStore } from 'react';
import { findAgentChange, subscribeToLevels, undoLevelChange } from '../acp/siteLevels';
import { defineMessages, useIntl } from '../i18n';

const i18n = defineMessages({
  changed: {
    id: 'acting.changed',
    defaultMessage: 'Your agent moved {origin} from level {from} to {to}: “{reason}”',
  },
  undo: { id: 'acting.undo', defaultMessage: 'Undo' },
  undone: { id: 'acting.undone', defaultMessage: 'Undone' },
});

export default function LevelChangeNote({
  sessionId,
  toolName,
  args,
}: {
  sessionId: string;
  toolName: string;
  args: Record<string, unknown>;
}) {
  const intl = useIntl();
  const isLevelCall = toolName === 'set_site_level' || toolName.endsWith('__set_site_level');
  const change = useSyncExternalStore(subscribeToLevels, () =>
    isLevelCall ? findAgentChange(sessionId, args.level, args.reason) : undefined
  );
  if (!change) return null;
  return (
    <div
      className="flex items-center justify-between gap-2 border-t border-border-primary px-4 py-2 text-xs text-text-secondary"
      data-testid="acting-level-change"
    >
      <span>
        {intl.formatMessage(i18n.changed, {
          origin: change.origin,
          from: change.from,
          to: change.to,
          reason: change.reason ?? '',
        })}
      </span>
      {change.undone ? (
        <span>{intl.formatMessage(i18n.undone)}</span>
      ) : (
        <button className="shrink-0 underline" onClick={() => undoLevelChange(change.id)}>
          {intl.formatMessage(i18n.undo)}
        </button>
      )}
    </div>
  );
}
