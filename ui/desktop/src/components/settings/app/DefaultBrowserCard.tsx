import { useCallback, useEffect, useState } from 'react';
import { defineMessages, useIntl } from '../../../i18n';
import { Button } from '../../ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../../ui/card';

const i18n = defineMessages({
  title: { id: 'settings.defaultBrowser.title', defaultMessage: 'Default browser' },
  description: {
    id: 'settings.defaultBrowser.description',
    defaultMessage:
      'Open links from other apps in Skink. Each link starts a new chat with the page beside it.',
  },
  isDefault: {
    id: 'settings.defaultBrowser.isDefault',
    defaultMessage: 'Skink is your default browser.',
  },
  makeDefault: {
    id: 'settings.defaultBrowser.makeDefault',
    defaultMessage: 'Make Skink my default browser',
  },
  installedOnly: {
    id: 'settings.defaultBrowser.installedOnly',
    defaultMessage: 'Only the installed app can be your default browser.',
  },
});

type Status = { isDefault: boolean; canBeDefault: boolean };

export default function DefaultBrowserCard() {
  const intl = useIntl();
  const [status, setStatus] = useState<Status | null>(null);

  const refresh = useCallback(() => {
    window.electron.defaultBrowser
      .get()
      .then(setStatus)
      .catch((error) => console.error('Failed to read the default browser:', error));
  }, []);

  // The system asks the user to confirm the change in its own dialog, so the
  // answer is only known once the window has the focus back.
  useEffect(() => {
    refresh();
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, [refresh]);

  const makeDefault = async () => {
    await window.electron.defaultBrowser.set();
    refresh();
  };

  return (
    <Card className="rounded-lg">
      <CardHeader className="pb-0">
        <CardTitle className="mb-1">{intl.formatMessage(i18n.title)}</CardTitle>
        <CardDescription>{intl.formatMessage(i18n.description)}</CardDescription>
      </CardHeader>
      <CardContent className="pt-4 px-4">
        {status === null ? null : status.isDefault ? (
          <p className="text-sm text-text-primary">{intl.formatMessage(i18n.isDefault)}</p>
        ) : status.canBeDefault ? (
          <Button variant="secondary" size="sm" onClick={() => void makeDefault()}>
            {intl.formatMessage(i18n.makeDefault)}
          </Button>
        ) : (
          <p className="text-sm text-text-muted">{intl.formatMessage(i18n.installedOnly)}</p>
        )}
      </CardContent>
    </Card>
  );
}
