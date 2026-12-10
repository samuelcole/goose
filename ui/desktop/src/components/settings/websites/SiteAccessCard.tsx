import { useSyncExternalStore } from 'react';
import { X } from 'lucide-react';
import { listAlwaysOrigins, revokeGrant, subscribeToGrants } from '../../../acp/pageGrants';
import { defineMessages, useIntl } from '../../../i18n';
import { Button } from '../../ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../../ui/card';

const i18n = defineMessages({
  title: { id: 'settings.siteAccess.title', defaultMessage: 'Site access' },
  description: {
    id: 'settings.siteAccess.description',
    defaultMessage: 'Sites the agent can always open and use the tools of, in the web pane',
  },
  empty: {
    id: 'settings.siteAccess.empty',
    defaultMessage: "You haven't always-allowed any site yet",
  },
  remove: { id: 'settings.siteAccess.remove', defaultMessage: 'Remove' },
});

export default function SiteAccessCard() {
  const intl = useIntl();
  const alwaysOrigins = useSyncExternalStore(subscribeToGrants, listAlwaysOrigins);
  return (
    <Card className="rounded-lg">
      <CardHeader className="pb-0">
        <CardTitle className="mb-1">{intl.formatMessage(i18n.title)}</CardTitle>
        <CardDescription>{intl.formatMessage(i18n.description)}</CardDescription>
      </CardHeader>
      <CardContent className="pt-4 px-4">
        {alwaysOrigins.length === 0 ? (
          <p className="text-sm text-text-muted">{intl.formatMessage(i18n.empty)}</p>
        ) : (
          <ul className="space-y-2">
            {alwaysOrigins.map((origin) => (
              <li
                key={origin}
                className="flex items-center justify-between gap-2 rounded-md border border-border-primary px-3 py-2"
              >
                <span className="truncate text-sm text-text-primary">{origin}</span>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => revokeGrant(origin)}
                  className="flex items-center gap-2"
                >
                  <X className="h-4 w-4" />
                  {intl.formatMessage(i18n.remove)}
                </Button>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
