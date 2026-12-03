import { useState, useSyncExternalStore } from 'react';
import { ChevronRight, X } from 'lucide-react';
import {
  clearReceipts,
  receiptOrigins,
  receiptsForOrigin,
  subscribeToReceipts,
} from '../../../acp/siteReceipts';
import { defineMessages, useIntl } from '../../../i18n';
import { cn } from '../../../utils';
import { Button } from '../../ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../../ui/card';
import { receivedFields, siteHost, visitedUrl } from '../../siteReceiptFormat';

const i18n = defineMessages({
  title: { id: 'settings.siteHistory.title', defaultMessage: 'What sites received' },
  description: {
    id: 'settings.siteHistory.description',
    defaultMessage:
      'What the agent has sent to each site: the latest 500 items per site, kept on this computer until you clear them.',
  },
  empty: {
    id: 'settings.siteHistory.empty',
    defaultMessage: 'No site has received anything from the agent yet.',
  },
  siteSummary: {
    id: 'settings.siteHistory.siteSummary',
    defaultMessage: '{site}, {count, plural, one {# item} other {# items}}',
  },
  clear: { id: 'settings.siteHistory.clear', defaultMessage: 'Clear {site}' },
  visit: { id: 'settings.siteHistory.visit', defaultMessage: 'A visit to {url}' },
  call: { id: 'settings.siteHistory.call', defaultMessage: '{tool}: {details}' },
  nothing: { id: 'settings.siteHistory.nothing', defaultMessage: 'nothing else' },
  failed: {
    id: 'settings.siteHistory.failed',
    defaultMessage: '(failed; may not have arrived)',
  },
});

function SiteHistory({ origin }: { origin: string }) {
  const intl = useIntl();
  const [open, setOpen] = useState(false);
  const receipts = useSyncExternalStore(subscribeToReceipts, () => receiptsForOrigin(origin));
  const site = siteHost(origin);

  return (
    <li className="rounded-md border border-border-primary px-3 py-2">
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => setOpen((value) => !value)}
          aria-expanded={open}
          aria-label={intl.formatMessage(i18n.siteSummary, { site, count: receipts.length })}
          className="flex min-w-0 items-center gap-1 text-sm text-text-primary"
        >
          <ChevronRight
            className={cn('h-4 w-4 shrink-0 transition-transform', open && 'rotate-90')}
          />
          <span className="truncate">
            {intl.formatMessage(i18n.siteSummary, { site, count: receipts.length })}
          </span>
        </button>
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
      {open && (
        <ul data-testid={`site-history-${origin}`} className="mt-2 space-y-1 pl-5 text-xs">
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
                  {receipt.failed && ` ${intl.formatMessage(i18n.failed)}`}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </li>
  );
}

export default function SiteHistoryCard() {
  const intl = useIntl();
  const origins = useSyncExternalStore(subscribeToReceipts, receiptOrigins);
  return (
    <Card className="rounded-lg">
      <CardHeader className="pb-0">
        <CardTitle className="mb-1">{intl.formatMessage(i18n.title)}</CardTitle>
        <CardDescription>{intl.formatMessage(i18n.description)}</CardDescription>
      </CardHeader>
      <CardContent className="pt-4 px-4">
        {origins.length === 0 ? (
          <p className="text-sm text-text-muted">{intl.formatMessage(i18n.empty)}</p>
        ) : (
          <ul className="space-y-2">
            {origins.map((origin) => (
              <SiteHistory key={origin} origin={origin} />
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
