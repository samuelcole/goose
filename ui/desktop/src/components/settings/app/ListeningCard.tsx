// The listening switch (SKK-264, ui/desktop/src/skink/listening/).
import { useState } from 'react';
import { defineMessages, useIntl } from '../../../i18n';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../../ui/card';
import { Switch } from '../../ui/switch';
import { useListening } from '../../../skink/listening/ListeningContext';
import { ListeningDisclaimer } from '../../../skink/listening/ListeningDisclaimer';
import { ListeningStatus } from '../../../skink/listening/ListeningStatus';

const i18n = defineMessages({
  title: { id: 'settings.listening.title', defaultMessage: 'Listening' },
  description: {
    id: 'settings.listening.description',
    defaultMessage:
      'Skink hears your conversations and calls, and keeps a summary of each one. Speech is written down on this Mac, and no audio is kept.',
  },
  switchLabel: {
    id: 'settings.listening.switchLabel',
    defaultMessage: 'Listen to my conversations',
  },
});

export default function ListeningCard() {
  const intl = useIntl();
  const listening = useListening();
  const [askingConsent, setAskingConsent] = useState(false);
  if (!listening) return null;
  const { state, disclaimerAccepted, turnOn, turnOff } = listening;

  const handleToggle = (checked: boolean) => {
    if (!checked) turnOff();
    else if (disclaimerAccepted) turnOn();
    else setAskingConsent(true);
  };

  return (
    <Card className="rounded-lg" data-testid="listening-card">
      <CardHeader className="pb-0">
        <CardTitle className="mb-1">{intl.formatMessage(i18n.title)}</CardTitle>
        <CardDescription>{intl.formatMessage(i18n.description)}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4 px-4 pt-4">
        <div className="flex items-center justify-between gap-2">
          <div className="text-sm text-text-primary">{intl.formatMessage(i18n.switchLabel)}</div>
          <Switch
            checked={state.status !== 'off'}
            onCheckedChange={handleToggle}
            variant="mono"
            aria-label={intl.formatMessage(i18n.switchLabel)}
          />
        </div>
        <ListeningStatus state={state} />
      </CardContent>
      <ListeningDisclaimer
        open={askingConsent}
        onCancel={() => setAskingConsent(false)}
        onAccept={() => {
          setAskingConsent(false);
          turnOn(true);
        }}
      />
    </Card>
  );
}
