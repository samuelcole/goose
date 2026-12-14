import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ProviderDetails } from '../../types/providers';
import type { OtariKeyInfo } from './otariMain';
import { isSavedOtari, savedOtariAddress } from './OtariSettingsCard';

export interface SavedOtari {
  provider: ProviderDetails;
  address: string;
  info: OtariKeyInfo;
}

export interface SavedOtariLookup {
  saved: SavedOtari | null;
  /** Whether `provider` may be listed as an ordinary card. */
  listable: (provider: ProviderDetails) => boolean;
  /** Drops the saved Otari, and any look for it still in flight. */
  forget: () => void;
}

/**
 * Finds the Otari provider Skink's connect saved among `providers`. Until the
 * look for this list ends, every provider that could be it is unlisted, so the
 * saved one never shows as a custom card; a look-alike the user made by hand
 * is listed as soon as the look clears it.
 */
export function useSavedOtari(providers: ProviderDetails[]): SavedOtariLookup {
  const [result, setResult] = useState<{
    for: ProviderDetails[];
    saved: SavedOtari | null;
    unlisted: string | null;
  } | null>(null);
  // Each look gets a number; `forget` bumps it so a look still in flight
  // can't bring back the provider it just removed.
  const look = useRef(0);

  useEffect(() => {
    const mine = ++look.current;
    void (async () => {
      let found: SavedOtari | null = null;
      try {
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
      } catch (error) {
        console.error('Failed to read the saved Otari:', error);
      }
      if (look.current !== mine) return;
      setResult({ for: providers, saved: found, unlisted: found?.provider.name ?? null });
    })();
  }, [providers]);

  // The forgotten provider stays unlisted until the list no longer has it.
  const forget = useCallback(() => {
    look.current++;
    setResult((current) => ({
      for: providers,
      saved: null,
      unlisted: current?.saved?.provider.name ?? current?.unlisted ?? null,
    }));
  }, [providers]);

  const settled = result?.for === providers;
  const unlisted = settled ? result.unlisted : null;
  const listable = useCallback(
    (provider: ProviderDetails) => (settled ? provider.name !== unlisted : !isSavedOtari(provider)),
    [settled, unlisted]
  );
  // While a new list is looked at, the card keeps showing the last one found.
  const saved = result?.saved ?? null;

  return useMemo(() => ({ saved, listable, forget }), [saved, listable, forget]);
}
