// Otari's card in Settings → Providers: the same connect flow as onboarding,
// plus managing and disconnecting a connected Otari (distro/otari.md).
import { useCallback, useEffect, useRef, useState } from 'react';
import { defineMessages, useIntl } from '../../i18n';
import type { ProviderDetails } from '../../types/providers';
import {
  acpDeleteCustomProvider,
  acpGetCustomProvider,
  acpReadDefaults,
  acpSaveDefaults,
} from '../../acp/providers';
import { useModelAndProvider } from '../../components/ModelAndProviderContext';
import CardContainer from '../../components/settings/providers/subcomponents/CardContainer';
import { Button } from '../../components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '../../components/ui/dialog';
import OtariConnect from './OtariConnect';
import type { OtariDisconnect, OtariKeyInfo } from './otariMain';
import { otariOperator, otariProviderName, parseOtariAddress } from './otariAddress';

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
  disconnectFailed: {
    id: 'otariSettings.disconnectFailed',
    defaultMessage: "Couldn't disconnect Otari. Try again.",
  },
  keyNotRevoked: {
    id: 'otariSettings.keyNotRevoked',
    defaultMessage:
      "Otari is disconnected, but its key couldn't be revoked. You can revoke it in Otari.",
  },
  inUse: {
    id: 'otariSettings.inUse',
    defaultMessage: 'Otari is the provider in use. Choose another provider first.',
  },
});

const CHAT_COMPLETIONS = /\/chat\/completions$/;

/** Could be one Skink's Otari connect saved; `savedOtariAddress` decides. */
export function isSavedOtari(provider: ProviderDetails): boolean {
  return (
    provider.name.startsWith('custom_') && /^Otari( \(.+\))?$/.test(provider.metadata.display_name)
  );
}

/**
 * The Otari API a provider Skink's connect saved talks to, or null for
 * anything else: its URL must be an Otari API's chat endpoint, and its name
 * the one Skink gives that server. A provider the user made by hand and
 * named Otari is left alone, as `findSavedOtari` in OtariConnect does.
 */
export async function savedOtariAddress(provider: ProviderDetails): Promise<string | null> {
  if (!isSavedOtari(provider)) return null;
  const { provider: config } = await acpGetCustomProvider(provider.name);
  if (!CHAT_COMPLETIONS.test(config.apiUrl)) return null;
  const parsed = parseOtariAddress(config.apiUrl.replace(CHAT_COMPLETIONS, ''));
  if (!parsed.ok || !parsed.prefix) return null;
  if (otariProviderName(otariOperator(parsed.origin)) !== provider.metadata.display_name)
    return null;
  return `${parsed.origin}${parsed.prefix}`;
}

/**
 * Deletes a custom provider, and revokes the key Otari's sign-in issued for
 * it only once goose has let go of it (goose refuses to delete the provider
 * in use), so a refusal never leaves goose holding a dead key. When revoking
 * fails, the kept key stays recorded, and the next connect to that Otari
 * revokes it.
 */
export async function deleteProviderRevokingOtari(
  provider: ProviderDetails
): Promise<OtariDisconnect> {
  const address = await savedOtariAddress(provider).catch(() => null);
  const ours =
    address !== null && (await window.electron.otari.keyInfo(address)).provider === provider.name;
  await acpDeleteCustomProvider(provider.name);
  if (!ours) return 'none';
  return window.electron.otari.disconnect(address).catch((error: unknown) => {
    console.error('Failed to revoke the Otari key:', error);
    return 'failed' as const;
  });
}

export function otariCardMatches(query: string): boolean {
  return 'otari'.includes(query.trim().toLowerCase());
}

interface OtariSettingsCardProps {
  providers: ProviderDetails[];
  onChanged: () => void;
  /** The provider this card shows, so the grid doesn't list it again. */
  onConnectedChange?: (providerName: string | null) => void;
}

type Problem = 'disconnectFailed' | 'keyNotRevoked' | 'inUse';

export default function OtariSettingsCard({
  providers,
  onChanged,
  onConnectedChange,
}: OtariSettingsCardProps) {
  const intl = useIntl();
  const { refreshCurrentModelAndProvider } = useModelAndProvider();
  const [connected, setConnected] = useState<{
    provider: ProviderDetails;
    address: string;
  } | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [keyInfo, setKeyInfo] = useState<OtariKeyInfo | null>(null);
  const [busy, setBusy] = useState(false);
  // A problem belongs to the connection it was about (null: none), so it
  // disappears when that connection changes some other way.
  const [problem, setProblem] = useState<{ kind: Problem; about: string | null } | null>(null);
  const connectedName = connected?.provider.name ?? null;
  const shownProblem = problem?.about === connectedName ? problem.kind : null;

  useEffect(() => {
    onConnectedChange?.(connectedName);
    return () => onConnectedChange?.(null);
  }, [connectedName, onConnectedChange]);

  // Each look for the saved Otari gets a number; Disconnect bumps it so a
  // look still in flight can't bring back the provider it just removed.
  const look = useRef(0);

  useEffect(() => {
    const mine = ++look.current;
    void (async () => {
      let found: { provider: ProviderDetails; address: string; info: OtariKeyInfo } | null = null;
      for (const provider of providers.filter(isSavedOtari)) {
        const address = await savedOtariAddress(provider).catch(() => null);
        if (!address) continue;
        // Only a provider Skink saved counts; a look-alike made by hand doesn't.
        const info = await window.electron.otari.keyInfo(address);
        if (info.provider === provider.name) {
          found = { provider, address, info };
          break;
        }
      }
      if (look.current !== mine) return;
      setConnected(found && { provider: found.provider, address: found.address });
      setKeyInfo(found?.info ?? null);
    })().catch((error) => console.error('Failed to read the saved Otari:', error));
    return () => {
      look.current++;
    };
  }, [providers]);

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
    const name = connected.provider.name;
    setBusy(true);
    setProblem(null);
    try {
      if ((await acpReadDefaults()).providerId === name) {
        setProblem({ kind: 'inUse', about: name });
        return;
      }
      const revoked = await deleteProviderRevokingOtari(connected.provider);
      look.current++;
      setConnected(null);
      setKeyInfo(null);
      if (revoked === 'failed') setProblem({ kind: 'keyNotRevoked', about: null });
      onChanged();
    } catch (error) {
      console.error('Failed to disconnect Otari:', error);
      setProblem({ kind: 'disconnectFailed', about: name });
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
            {shownProblem ? (
              <p role="alert" className="text-xs text-text-danger mt-1">
                {intl.formatMessage(i18n[shownProblem])}
              </p>
            ) : (
              <p className="text-xs text-text-secondary mt-1">
                {connected
                  ? connected.provider.metadata.display_name
                  : intl.formatMessage(i18n.description)}
              </p>
            )}
          </div>
        }
        body={
          connected ? (
            <div className="flex flex-wrap gap-1">
              <Button
                size="xs"
                variant="outline"
                disabled={busy}
                onClick={stop(() => setConnecting(true))}
              >
                {intl.formatMessage(i18n.connectAgain)}
              </Button>
              {keyInfo?.manageable && (
                <Button
                  size="xs"
                  variant="outline"
                  disabled={busy}
                  onClick={stop(() => void window.electron.otari.openManage(connected.address))}
                >
                  {intl.formatMessage(i18n.manageKey)}
                </Button>
              )}
              <Button
                size="xs"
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
