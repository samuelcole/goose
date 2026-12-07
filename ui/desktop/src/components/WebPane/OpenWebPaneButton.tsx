import { Globe } from 'lucide-react';
import { useSyncExternalStore } from 'react';
import { getWebPane, openBlankWebPane, subscribeToWebPanes } from '../../acp/webPane';
import { defineMessages, useIntl } from '../../i18n';

const i18n = defineMessages({
  open: { id: 'webPane.open', defaultMessage: 'Open a web page' },
});

/** The globe that opens a web pane, for the user to go somewhere themselves. */
export function WebPaneOpenButton({ onClick }: { onClick: () => void }) {
  const intl = useIntl();
  return (
    <button
      type="button"
      className="no-drag rounded-md p-1.5 text-text-secondary hover:bg-black/10 hover:text-text-primary dark:hover:bg-white/10"
      onClick={onClick}
      title={intl.formatMessage(i18n.open)}
      aria-label={intl.formatMessage(i18n.open)}
      data-testid="web-pane-open"
    >
      <Globe size={16} />
    </button>
  );
}

/** Opens this chat's web pane, empty, while it has none. */
export default function OpenWebPaneButton({ sessionId }: { sessionId: string }) {
  const isOpen =
    useSyncExternalStore(subscribeToWebPanes, () => getWebPane(sessionId)) !== undefined;
  if (isOpen) return null;
  return <WebPaneOpenButton onClick={() => openBlankWebPane(sessionId)} />;
}
