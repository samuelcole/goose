// Every site the user or the agent has dealt with, listed once: what the site
// received from the agent, and what the agent keeps about how it works.
import { useState, useSyncExternalStore } from 'react';
import { ChevronRight } from 'lucide-react';
import {
  mapFor,
  mapOrigins,
  mapsVersion,
  publisherOrigins,
  subscribeToMaps,
} from '../../../acp/agentMaps';
import { receiptOrigins, receiptsForOrigin, subscribeToReceipts } from '../../../acp/siteReceipts';
import { defineMessages, useIntl } from '../../../i18n';
import { cn } from '../../../utils';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../../ui/card';
import { siteHost } from '../../siteReceiptFormat';
import { SiteActivityPanel } from './SiteActivityPanel';
import { SiteMapPanel, siteMapMessages, useSiteMaps } from './SiteMapPanel';

const i18n = defineMessages({
  title: { id: 'settings.sites.title', defaultMessage: 'Your sites' },
  description: {
    id: 'settings.sites.description',
    defaultMessage:
      'Each site your agent has visited or sent something to: what the site received, and what your agent keeps about how it works.',
  },
  empty: { id: 'settings.sites.empty', defaultMessage: 'No sites yet.' },
  received: {
    id: 'settings.sites.received',
    defaultMessage: '{count, plural, one {# item received} other {# items received}}',
  },
  hasMap: { id: 'settings.sites.hasMap', defaultMessage: 'agent map' },
  receivedHeading: { id: 'settings.sites.receivedHeading', defaultMessage: 'What it received' },
  receivedNone: {
    id: 'settings.sites.receivedNone',
    defaultMessage: 'Nothing yet, or you cleared it.',
  },
  keptHeading: { id: 'settings.sites.keptHeading', defaultMessage: 'What your agent keeps' },
});

function SiteRow({
  origin,
  open,
  onToggle,
}: {
  origin: string;
  open: boolean;
  onToggle: () => void;
}) {
  const intl = useIntl();
  const received = useSyncExternalStore(
    subscribeToReceipts,
    () => receiptsForOrigin(origin).length
  );
  const hasMap = !!mapFor(origin);
  const site = siteHost(origin);
  const details = [
    received > 0 ? intl.formatMessage(i18n.received, { count: received }) : null,
    hasMap ? intl.formatMessage(i18n.hasMap) : null,
  ].filter(Boolean);

  return (
    <li className="rounded-md border border-border-primary px-3 py-2">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        className="flex w-full min-w-0 items-center gap-1 text-left text-sm text-text-primary"
      >
        <ChevronRight
          className={cn('h-4 w-4 shrink-0 transition-transform', open && 'rotate-90')}
        />
        <span className="truncate">{site}</span>
        {details.length > 0 && (
          <span className="ml-2 truncate text-xs text-text-muted">{details.join(' · ')}</span>
        )}
      </button>
      {open && (
        <div className="mt-2 space-y-4 pl-5">
          <section className="space-y-2">
            <h4 className="text-xs font-medium text-text-secondary">
              {intl.formatMessage(i18n.receivedHeading)}
            </h4>
            {received > 0 ? (
              <SiteActivityPanel origin={origin} />
            ) : (
              <p className="text-xs text-text-muted">{intl.formatMessage(i18n.receivedNone)}</p>
            )}
          </section>
          <section className="space-y-2">
            <h4 className="text-xs font-medium text-text-secondary">
              {intl.formatMessage(i18n.keptHeading)}
            </h4>
            <SiteMapPanel origin={origin} />
          </section>
        </div>
      )}
    </li>
  );
}

export default function SitesCard() {
  const intl = useIntl();
  const { checked, loaded } = useSiteMaps();
  useSyncExternalStore(subscribeToMaps, mapsVersion);
  const withActivity = useSyncExternalStore(subscribeToReceipts, receiptOrigins);
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const toggle = (origin: string) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (!next.delete(origin)) next.add(origin);
      return next;
    });
  // An open entry stays listed until it's closed, even once the site has
  // nothing left, so clearing one part never pulls away a dialog open in it.
  const origins = [
    ...new Set([...withActivity, ...mapOrigins(), ...publisherOrigins(), ...open]),
  ].sort((a, b) => siteHost(a).localeCompare(siteHost(b)));

  return (
    <Card className="rounded-lg">
      <CardHeader className="pb-0">
        <CardTitle className="mb-1">{intl.formatMessage(i18n.title)}</CardTitle>
        <CardDescription>{intl.formatMessage(i18n.description)}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-2 px-4 pt-4">
        {origins.length > 0 ? (
          <ul className="space-y-2">
            {origins.map((origin) => (
              <SiteRow
                key={origin}
                origin={origin}
                open={open.has(origin)}
                onToggle={() => toggle(origin)}
              />
            ))}
          </ul>
        ) : (
          checked && <p className="text-sm text-text-muted">{intl.formatMessage(i18n.empty)}</p>
        )}
        {checked && !loaded && (
          <p className="text-xs text-text-muted">{intl.formatMessage(siteMapMessages.notLoaded)}</p>
        )}
      </CardContent>
    </Card>
  );
}
