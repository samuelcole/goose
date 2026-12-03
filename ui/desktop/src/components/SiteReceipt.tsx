import { useState, useSyncExternalStore } from 'react';
import { ChevronRight } from 'lucide-react';
import {
  findReceiptForToolCall,
  receiptOrigins,
  receiptsForOrigin,
  subscribeToReceipts,
  type SiteReceipt as SiteReceiptRecord,
} from '../acp/siteReceipts';
import { defineMessages, useIntl } from '../i18n';
import { cn } from '../utils';
import type { TurnContext } from './messageRowContext';
import { receivedFields, siteHost, visitedUrl } from './siteReceiptFormat';

const i18n = defineMessages({
  received: { id: 'siteReceipt.received', defaultMessage: '{site} received:' },
  visit: { id: 'siteReceipt.visit', defaultMessage: 'a visit to {url}' },
  nothing: {
    id: 'siteReceipt.nothing',
    defaultMessage: 'a call to {tool}, with nothing else',
  },
  toggle: { id: 'siteReceipt.toggle', defaultMessage: 'What stayed with you' },
  onlyYou: { id: 'siteReceipt.onlyYou', defaultMessage: 'Only you can see this.' },
  request: { id: 'siteReceipt.request', defaultMessage: 'Your request: “{request}”' },
  noRequest: { id: 'siteReceipt.noRequest', defaultMessage: 'Your request: none yet' },
  conversation: {
    id: 'siteReceipt.conversation',
    defaultMessage:
      'This conversation: {count, plural, one {# earlier message} other {# earlier messages}}',
  },
  memories: { id: 'siteReceipt.memories', defaultMessage: 'Memories: none yet' },
  otherSites: {
    id: 'siteReceipt.otherSites',
    defaultMessage: 'What other sites returned: {sites}',
  },
  onlyListed: {
    id: 'siteReceipt.onlyListed',
    defaultMessage: '{site} received only what is listed above.',
  },
});

// Sites that received something earlier in this chat, so their results were
// also available to the agent.
function earlierSites(receipt: SiteReceiptRecord): string[] {
  const sites: string[] = [];
  for (const origin of receiptOrigins()) {
    if (origin === receipt.origin) continue;
    const earlier = receiptsForOrigin(origin).some(
      (r) => r.sessionId === receipt.sessionId && r.at < receipt.at
    );
    if (earlier) sites.push(siteHost(origin));
  }
  return sites;
}

interface SiteReceiptProps {
  sessionId: string;
  toolCallId: string;
  toolName: string;
  args: Record<string, unknown>;
  turn?: TurnContext;
}

export default function SiteReceipt({
  sessionId,
  toolCallId,
  toolName,
  args,
  turn,
}: SiteReceiptProps) {
  const intl = useIntl();
  const [open, setOpen] = useState(false);
  const receipt = useSyncExternalStore(subscribeToReceipts, () =>
    findReceiptForToolCall(sessionId, toolCallId, toolName, args)
  );
  if (!receipt) return null;

  const site = siteHost(receipt.origin);
  const url = visitedUrl(receipt);
  const fields = receivedFields(receipt);
  const details = url
    ? [intl.formatMessage(i18n.visit, { url })]
    : fields.length > 0
      ? fields
      : [intl.formatMessage(i18n.nothing, { tool: receipt.tool })];
  const others = open ? earlierSites(receipt) : [];

  return (
    <div data-testid="site-receipt" className="border-t border-border-primary px-4 py-2 text-xs">
      <div className="text-text-primary">
        <span className="font-medium">{intl.formatMessage(i18n.received, { site })}</span>{' '}
        {details.join(', ')}
      </div>
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        className="mt-1 flex items-center gap-1 text-text-muted hover:text-text-primary"
        aria-expanded={open}
      >
        <ChevronRight className={cn('h-3 w-3 transition-transform', open && 'rotate-90')} />
        {intl.formatMessage(i18n.toggle)}
      </button>
      {open && (
        <div data-testid="site-receipt-private" className="mt-1 space-y-0.5 pl-4 text-text-muted">
          <p className="italic">{intl.formatMessage(i18n.onlyYou)}</p>
          <p>
            {turn?.request
              ? intl.formatMessage(i18n.request, { request: turn.request })
              : intl.formatMessage(i18n.noRequest)}
          </p>
          <p>{intl.formatMessage(i18n.conversation, { count: turn?.earlierMessages ?? 0 })}</p>
          <p>{intl.formatMessage(i18n.memories)}</p>
          {others.length > 0 && (
            <p>{intl.formatMessage(i18n.otherSites, { sites: others.join(', ') })}</p>
          )}
          <p className="text-text-primary">{intl.formatMessage(i18n.onlyListed, { site })}</p>
        </div>
      )}
    </div>
  );
}
