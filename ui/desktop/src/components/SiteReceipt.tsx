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
import { receivedFields, siteHost, truncateMemoryText, visitedUrl } from './siteReceiptFormat';
import type { RecalledMemory } from '../skink/memory/types';

const i18n = defineMessages({
  received: { id: 'siteReceipt.received', defaultMessage: '{site} received:' },
  mayHaveReceived: {
    id: 'siteReceipt.mayHaveReceived',
    defaultMessage: '{site} may have received:',
  },
  failed: {
    id: 'siteReceipt.failed',
    defaultMessage: 'The call failed, so it may not have reached {site}.',
  },
  goosePlus: {
    id: 'siteReceipt.goosePlus',
    defaultMessage:
      "goose also sent this chat's ID, the path of the folder it's working in, and an ID for the call.",
  },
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
  memoriesNone: { id: 'siteReceipt.memoriesNone', defaultMessage: 'Memories: none' },
  memoriesCount: {
    id: 'siteReceipt.memoriesCount',
    defaultMessage: '{count, plural, one {Memories: # memory} other {Memories: # memories}}',
  },
  memoryFromChat: {
    id: 'siteReceipt.memoryFromChat',
    defaultMessage: 'from a chat on {date}',
  },
  memoryImported: { id: 'siteReceipt.memoryImported', defaultMessage: 'imported' },
  memoryEntry: { id: 'siteReceipt.memoryEntry', defaultMessage: '{text} ({source})' },
  containsMemory: {
    id: 'siteReceipt.containsMemory',
    defaultMessage: 'This call included something from your memory.',
  },
  earlierSites: {
    id: 'siteReceipt.earlierSites',
    defaultMessage: 'What sites returned earlier: {sites}',
  },
  onlyListed: {
    id: 'siteReceipt.onlyListed',
    defaultMessage: 'The agent sent {site} only what is listed above.',
  },
});

// Sites the agent called earlier in this chat, so what they returned was
// also available to it.
function earlierSites(receipt: SiteReceiptRecord): string[] {
  const sites: string[] = [];
  for (const origin of receiptOrigins()) {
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
  const memories = turn?.recalledMemories ?? [];

  function memorySourceLabel(memory: RecalledMemory): string {
    return memory.provenance.source === 'import'
      ? intl.formatMessage(i18n.memoryImported)
      : intl.formatMessage(i18n.memoryFromChat, {
          date: intl.formatDate(memory.provenance.at, { dateStyle: 'medium' }),
        });
  }

  return (
    <div data-testid="site-receipt" className="border-t border-border-primary px-4 py-2 text-xs">
      <div className="text-text-primary">
        <span className="font-medium">
          {intl.formatMessage(receipt.failed ? i18n.mayHaveReceived : i18n.received, { site })}
        </span>{' '}
        {details.join(', ')}
      </div>
      {receipt.kind === 'site_server' && (
        <div className="text-text-muted">{intl.formatMessage(i18n.goosePlus)}</div>
      )}
      {receipt.failed && (
        <div className="text-text-muted">{intl.formatMessage(i18n.failed, { site })}</div>
      )}
      {receipt.containsMemory && (
        <div className="text-text-muted">{intl.formatMessage(i18n.containsMemory)}</div>
      )}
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
          <p>
            {memories.length > 0
              ? intl.formatMessage(i18n.memoriesCount, { count: memories.length })
              : intl.formatMessage(i18n.memoriesNone)}
          </p>
          {memories.length > 0 && (
            <ul className="list-disc space-y-0.5 pl-4">
              {memories.map((memory, index) => (
                <li key={index}>
                  {intl.formatMessage(i18n.memoryEntry, {
                    text: truncateMemoryText(memory.content),
                    source: memorySourceLabel(memory),
                  })}
                </li>
              ))}
            </ul>
          )}
          {others.length > 0 && (
            <p>{intl.formatMessage(i18n.earlierSites, { sites: others.join(', ') })}</p>
          )}
          <p className="text-text-primary">{intl.formatMessage(i18n.onlyListed, { site })}</p>
        </div>
      )}
    </div>
  );
}
