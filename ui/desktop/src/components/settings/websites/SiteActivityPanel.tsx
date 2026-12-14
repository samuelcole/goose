import { useSyncExternalStore } from 'react';
import { X } from 'lucide-react';
import { clearReceipts, receiptsForOrigin, subscribeToReceipts } from '../../../acp/siteReceipts';
import { defineMessages, useIntl } from '../../../i18n';
import { Button } from '../../ui/button';
import { receivedFields, siteHost, visitedUrl } from '../../siteReceiptFormat';

const i18n = defineMessages({
  clear: { id: 'settings.siteHistory.clear', defaultMessage: 'Clear {site}' },
  visit: { id: 'settings.siteHistory.visit', defaultMessage: 'A visit to {url}' },
  call: { id: 'settings.siteHistory.call', defaultMessage: '{tool}: {details}' },
  nothing: { id: 'settings.siteHistory.nothing', defaultMessage: 'nothing else' },
  failed: {
    id: 'settings.siteHistory.failed',
    defaultMessage: '(failed; may not have arrived)',
  },
  ranByUser: {
    id: 'settings.siteHistory.ranByUser',
    defaultMessage: '(you ran it; your agent made the tool)',
  },
  ranSiteTool: {
    id: 'settings.siteHistory.ranSiteTool',
    defaultMessage: '(you ran it)',
  },
  madeByAgent: {
    id: 'settings.siteHistory.madeByAgent',
    defaultMessage: '(your agent ran its own tool)',
  },
});

// What the agent has sent to one site: the latest 500 items, kept on this
// computer until the user clears them. Shown under the site's entry in
// Settings → Websites.
export function SiteActivityPanel({ origin }: { origin: string }) {
  const intl = useIntl();
  const receipts = useSyncExternalStore(subscribeToReceipts, () => receiptsForOrigin(origin));
  const site = siteHost(origin);
  if (receipts.length === 0) return null;

  return (
    <div className="space-y-2">
      <ul data-testid={`site-history-${origin}`} className="space-y-1 text-xs">
        {receipts.map((receipt) => {
          const url = visitedUrl(receipt);
          const fields = receivedFields(receipt);
          return (
            <li key={receipt.id} className="text-text-muted">
              <span className="mr-2 tabular-nums">
                {intl.formatDate(receipt.at, { dateStyle: 'short', timeStyle: 'short' })}
              </span>
              <span className="text-text-primary">
                {url
                  ? intl.formatMessage(i18n.visit, { url })
                  : intl.formatMessage(i18n.call, {
                      tool: receipt.tool,
                      details:
                        fields.length > 0 ? fields.join(', ') : intl.formatMessage(i18n.nothing),
                    })}
                {receipt.madeBy &&
                  ` ${intl.formatMessage(receipt.ranBy === 'user' ? i18n.ranByUser : i18n.madeByAgent)}`}
                {!receipt.madeBy &&
                  receipt.ranBy === 'user' &&
                  ` ${intl.formatMessage(i18n.ranSiteTool)}`}
                {receipt.failed && ` ${intl.formatMessage(i18n.failed)}`}
              </span>
            </li>
          );
        })}
      </ul>
      <Button
        variant="ghost"
        size="sm"
        onClick={() => clearReceipts(origin)}
        aria-label={intl.formatMessage(i18n.clear, { site })}
        className="flex items-center gap-2"
      >
        <X className="h-4 w-4" />
        {intl.formatMessage(i18n.clear, { site })}
      </Button>
    </div>
  );
}
