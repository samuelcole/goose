// Otari's card in Settings → Providers: the same connect flow as onboarding,
// plus managing and disconnecting a connected Otari (distro/otari.md).
import { useCallback, useEffect, useState } from 'react';
import { defineMessages, useIntl } from '../../i18n';
import type { ProviderDetails } from '../../types/providers';
import {
  acpDeleteCustomProvider,
  acpGetCustomProvider,
  acpSaveDefaults,
} from '../../acp/providers';
import { useModelAndProvider } from '../../components/ModelAndProviderContext';
import CardContainer from '../../components/settings/providers/subcomponents/CardContainer';
import { Button } from '../../components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '../../components/ui/dialog';
import OtariConnect from './OtariConnect';
import type { OtariKeyInfo } from './otariMain';

const i18n = defineMessages({
  title: { id: 'otariSettings.title', defaultMessage: 'Otari' },
  description: {
    id: 'otariSettings.description',
    defaultMessage: 'Sign in to otari.ai, or use Otari on this computer.',
  },
  connect: { id: 'otariSettings.connect', defaultMessage: 'Connect Otari' },
  connectAgain: { id: 'otariSettings.connectAgain', defaultMessage: 'Connect again' },
  manageKey: { id: 'otariSettings.manageKey', defaultMessage: 'Manage key' },
  disconnect: { id: 'otariSettings.disconnect', defaultMessage: 'Disconnect' },
  revokeFailed: {
    id: 'otariSettings.revokeFailed',
    defaultMessage: "Couldn't revoke the key, so Otari is still connected. Try again.",
  },
});

const CHAT_COMPLETIONS = /\/chat\/completions$/;

/** A provider Skink's Otari connect saved: "Otari", or "Otari (<host>)". */
export function isSavedOtari(provider: ProviderDetails): boolean {
  return (
    provider.name.startsWith('custom_') && /^Otari( \(.+\))?$/.test(provider.metadata.display_name)
  );
}

/** The Otari API a saved provider talks to, as the main process expects it. */
export async function savedOtariAddress(providerName: string): Promise<string | null> {
  const { provider } = await acpGetCustomProvider(providerName);
  return CHAT_COMPLETIONS.test(provider.apiUrl)
    ? provider.apiUrl.replace(CHAT_COMPLETIONS, '')
    : null;
}

export function otariCardMatches(query: string): boolean {
  return 'otari'.includes(query.trim().toLowerCase());
}

interface OtariSettingsCardProps {
  providers: ProviderDetails[];
  onChanged: () => void;
}

export default function OtariSettingsCard({ providers, onChanged }: OtariSettingsCardProps) {
  const intl = useIntl();
  const { refreshCurrentModelAndProvider } = useModelAndProvider();
  const connected = providers.find(isSavedOtari);
  const [connecting, setConnecting] = useState(false);
  const [address, setAddress] = useState<string | null>(null);
  const [keyInfo, setKeyInfo] = useState<OtariKeyInfo | null>(null);
  const [busy, setBusy] = useState(false);
  const [revokeFailed, setRevokeFailed] = useState(false);

  useEffect(() => {
    setAddress(null);
    setKeyInfo(null);
    if (!connected) return;
    let current = true;
    void (async () => {
      const found = await savedOtariAddress(connected.name);
      if (!current || !found) return;
      setAddress(found);
      const info = await window.electron.otari.keyInfo(found);
      if (current) setKeyInfo(info);
    })().catch((error) => console.error('Failed to read the saved Otari:', error));
    return () => {
      current = false;
    };
  }, [connected]);

  const handleConfigured = useCallback(
    async (providerName: string, modelId?: string) => {
      await acpSaveDefaults(providerName, modelId ?? null);
      await refreshCurrentModelAndProvider();
      setConnecting(false);
      onChanged();
    },
    [onChanged, refreshCurrentModelAndProvider]
  );

  const disconnect = async () => {
    if (!connected) return;
    setBusy(true);
    setRevokeFailed(false);
    try {
      const target = address ?? (await savedOtariAddress(connected.name));
      if (target && (await window.electron.otari.disconnect(target)) === 'failed') {
        setRevokeFailed(true);
        return;
      }
      await acpDeleteCustomProvider(connected.name);
      onChanged();
    } finally {
      setBusy(false);
    }
  };

  const stop = (action: () => void) => (event: React.MouseEvent) => {
    event.stopPropagation();
    action();
  };

  return (
    <>
      <CardContainer
        testId="otari-settings-card"
        grayedOut={false}
        onClick={() => {
          if (!connected) setConnecting(true);
        }}
        header={
          <div>
            <h3 className="text-base font-medium text-text-primary">
              {intl.formatMessage(i18n.title)}
            </h3>
            <p className="text-xs text-text-secondary mt-1">
              {connected ? connected.metadata.display_name : intl.formatMessage(i18n.description)}
            </p>
            {revokeFailed && (
              <p role="alert" className="text-xs text-text-danger mt-1">
                {intl.formatMessage(i18n.revokeFailed)}
              </p>
            )}
          </div>
        }
        body={
          connected ? (
            <div className="flex flex-wrap gap-1">
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={stop(() => setConnecting(true))}
              >
                {intl.formatMessage(i18n.connectAgain)}
              </Button>
              {keyInfo?.manageable && address && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={stop(() => void window.electron.otari.openManage(address))}
                >
                  {intl.formatMessage(i18n.manageKey)}
                </Button>
              )}
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={stop(() => void disconnect())}
              >
                {intl.formatMessage(i18n.disconnect)}
              </Button>
            </div>
          ) : (
            <Button size="sm" onClick={stop(() => setConnecting(true))}>
              {intl.formatMessage(i18n.connect)}
            </Button>
          )
        }
      />
      <Dialog open={connecting} onOpenChange={setConnecting}>
        <DialogContent className="sm:max-w-[520px]">
          <DialogHeader>
            <DialogTitle>{intl.formatMessage(i18n.title)}</DialogTitle>
          </DialogHeader>
          {connecting && <OtariConnect onConfigured={handleConfigured} />}
        </DialogContent>
      </Dialog>
    </>
  );
}
