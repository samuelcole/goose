import { Globe } from 'lucide-react';
import { openBlankWebPane } from '../../acp/webPane';
import { defineMessages, useIntl } from '../../i18n';
import { useWebPane } from './WebPanePanel';

const i18n = defineMessages({
  open: { id: 'webPane.open', defaultMessage: 'Open a web page' },
});

/** Opens this chat's web pane, empty, for the user to go somewhere themselves. */
export default function OpenWebPaneButton({ sessionId }: { sessionId: string }) {
  const intl = useIntl();
  const isOpen = useWebPane(sessionId) !== undefined;
  if (isOpen) return null;
  return (
    <button
      type="button"
      className="no-drag rounded-md p-1.5 text-text-secondary hover:bg-black/10 hover:text-text-primary dark:hover:bg-white/10"
      onClick={() => openBlankWebPane(sessionId)}
      title={intl.formatMessage(i18n.open)}
      aria-label={intl.formatMessage(i18n.open)}
      data-testid="web-pane-open"
    >
      <Globe size={16} />
    </button>
  );
}
