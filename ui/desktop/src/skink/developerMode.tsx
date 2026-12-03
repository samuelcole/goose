import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from 'react';
import { useConfig } from '../components/ConfigContext';
import { acpUpsertConfig } from '../acp/config';
import { addConfigExtension, type ConfiguredExtensionEntry } from '../acp/extensions';
import { nameToKey } from '../components/settings/extensions/utils';
import type { ExtensionConfig } from '../types/extensions';

export const DEVELOPER_EXTENSION_KEY = 'developer';
export const ANALYZE_EXTENSION_KEY = 'analyze';
const TELEMETRY_CONFIG_KEY = 'GOOSE_TELEMETRY_ENABLED';
const DEVELOPER_MODE_CONFIG_KEY = 'SKINK_DEVELOPER_MODE';

const developerExtensionConfig = (): ExtensionConfig => ({
  type: 'builtin',
  name: 'developer',
  description: 'General development tools useful for software engineering.',
  display_name: 'Developer',
  timeout: 300,
  bundled: true,
});

const analyzeExtensionConfig = (): ExtensionConfig => ({
  type: 'platform',
  name: 'analyze',
  description:
    'Analyze code structure with tree-sitter: directory overviews, file details, symbol call graphs',
  display_name: 'Analyze',
  bundled: true,
});

// The bundled "developer" extension and the platform "developer" extension
// share the config key "developer". When no entry has ever been persisted,
// Rust reports it (and "analyze") as enabled via their `default_enabled`
// fallback, so a plain "is developer enabled" read can't tell a fresh
// install from one that genuinely turned it on. A real prior install, or
// Skink's own earlier sync, persists the entry as `type: 'builtin'`; the
// Rust-side fallback never does. That's the only state available before
// the bundled-extension sync runs that tells the two apart.
function hadDeveloperToolsBeforeSkink(extensions: ConfiguredExtensionEntry[]): boolean {
  const developer = extensions.find((ext) => nameToKey(ext.name) === DEVELOPER_EXTENSION_KEY);
  return developer?.type === 'builtin' && developer.enabled;
}

/**
 * Runs once per install, the first time Skink sees it. Decides consumer vs.
 * developer mode from the extension state captured before the bundled
 * extension sync ran, so the sync (which would otherwise report "developer"
 * as already enabled through Rust's own fallback) can't mask a fresh
 * install as an existing one.
 */
export async function ensureDeveloperModeInitialized(
  extensionsBeforeSync: ConfiguredExtensionEntry[]
): Promise<void> {
  const alreadyInitialized = (await window.electron.getSetting('developerMode')) !== undefined;
  if (alreadyInitialized) {
    return;
  }

  const developerModeEnabled = hadDeveloperToolsBeforeSkink(extensionsBeforeSync);

  if (!developerModeEnabled) {
    await addConfigExtension(developerExtensionConfig(), false);
    await addConfigExtension(analyzeExtensionConfig(), false);
  }

  await acpUpsertConfig(TELEMETRY_CONFIG_KEY, false, false);
  await acpUpsertConfig(DEVELOPER_MODE_CONFIG_KEY, developerModeEnabled, false);
  await window.electron.setSetting('developerMode', developerModeEnabled);
}

export interface UseDeveloperModeResult {
  enabled: boolean;
  setEnabled: (value: boolean) => Promise<void>;
}

const DeveloperModeContext = createContext<UseDeveloperModeResult | null>(null);

/**
 * Loads the `developerMode` setting and shares it with every consumer,
 * so a change made in Settings is reflected everywhere else (e.g. the nav)
 * without a reload. Until the setting loads, Developer mode reads as off.
 */
export function DeveloperModeProvider({ children }: { children: ReactNode }) {
  const { setExtensionEnabled, extensionsList } = useConfig();
  const [enabled, setEnabledState] = useState(false);

  // First-run setup writes the setting after this provider mounts, then
  // ConfigContext refreshes the extension list, so re-read on each refresh.
  useEffect(() => {
    let mounted = true;
    window.electron.getSetting('developerMode').then((value) => {
      if (mounted) {
        setEnabledState(value ?? false);
      }
    });
    return () => {
      mounted = false;
    };
  }, [extensionsList]);

  const setEnabled = useCallback(
    async (value: boolean) => {
      await window.electron.setSetting('developerMode', value);
      await acpUpsertConfig(DEVELOPER_MODE_CONFIG_KEY, value, false);
      await setExtensionEnabled(DEVELOPER_EXTENSION_KEY, value);
      await setExtensionEnabled(ANALYZE_EXTENSION_KEY, value);
      setEnabledState(value);
    },
    [setExtensionEnabled]
  );

  return (
    <DeveloperModeContext.Provider value={{ enabled, setEnabled }}>
      {children}
    </DeveloperModeContext.Provider>
  );
}

export function useDeveloperMode(): UseDeveloperModeResult {
  const context = useContext(DeveloperModeContext);
  if (!context) {
    throw new Error('useDeveloperMode must be used within a DeveloperModeProvider');
  }
  return context;
}
