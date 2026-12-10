import { useSyncExternalStore } from 'react';
import { X } from 'lucide-react';
import { forgetAgentSite, listAgentSites, subscribeToAgentGrants } from '../../../acp/agentGrants';
import { defineMessages, useIntl } from '../../../i18n';
import { Button } from '../../ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../../ui/card';

const i18n = defineMessages({
  title: { id: 'settings.agentSites.title', defaultMessage: 'Sites that use your agent' },
  description: {
    id: 'settings.agentSites.description',
    defaultMessage:
      'Sites you said could always use your agent, and sites you told never to ask. Removing one takes effect at once; the site can ask again.',
  },
  allowed: { id: 'settings.agentSites.allowed', defaultMessage: 'Can use your agent' },
  blocked: { id: 'settings.agentSites.blocked', defaultMessage: 'Never asks' },
  empty: { id: 'settings.agentSites.empty', defaultMessage: 'No sites yet.' },
  remove: { id: 'settings.agentSites.remove', defaultMessage: 'Remove' },
});

function SiteList({ label, origins }: { label: string; origins: string[] }) {
  const intl = useIntl();
  if (origins.length === 0) return null;
  return (
    <div>
      <p className="mb-2 text-xs text-text-secondary">{label}</p>
      <ul className="space-y-2">
        {origins.map((origin) => (
          <li
            key={origin}
            className="flex items-center justify-between gap-2 rounded-md border border-border-primary px-3 py-2"
          >
            <span className="truncate text-sm text-text-primary">{origin}</span>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => forgetAgentSite(origin)}
              className="flex items-center gap-2"
            >
              <X className="h-4 w-4" />
              {intl.formatMessage(i18n.remove)}
            </Button>
          </li>
        ))}
      </ul>
    </div>
  );
}

export default function AgentSitesCard() {
  const intl = useIntl();
  const sites = useSyncExternalStore(subscribeToAgentGrants, listAgentSites);
  return (
    <Card className="rounded-lg">
      <CardHeader className="pb-0">
        <CardTitle className="mb-1">{intl.formatMessage(i18n.title)}</CardTitle>
        <CardDescription>{intl.formatMessage(i18n.description)}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4 pt-4 px-4">
        {sites.allowed.length === 0 && sites.blocked.length === 0 ? (
          <p className="text-sm text-text-muted">{intl.formatMessage(i18n.empty)}</p>
        ) : (
          <>
            <SiteList label={intl.formatMessage(i18n.allowed)} origins={sites.allowed} />
            <SiteList label={intl.formatMessage(i18n.blocked)} origins={sites.blocked} />
          </>
        )}
      </CardContent>
    </Card>
  );
}
