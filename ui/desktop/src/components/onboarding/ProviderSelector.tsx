import { useState, useEffect, useMemo, useRef, type ReactNode } from 'react';
import {
  acpCreateCustomProviderFromRequest,
  acpGetProviderDetails,
  acpListCatalogProviderDetails,
  acpListSetupProviderDetails,
} from '../../acp/providers';
import type { ProviderDetails, UpdateCustomProviderRequest } from '../../types/providers';
import { Select } from '../ui/Select';
import ProviderConfigForm from './ProviderConfigForm';
import CustomProviderForm from '../settings/providers/modal/subcomponents/forms/CustomProviderForm';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '../ui/dialog';
import { Cloud, HardDrive, Plus, UserRound } from 'lucide-react';
import OtariConnect from '../../skink/otari/OtariConnect';
import SuggestedLocalModel from '../../skink/localModels/SuggestedLocalModel';
import { LINK_CLASS, MoreOptions } from '../../skink/onboarding/MoreOptions';
import { CHATGPT_PROVIDER, SignInWithChatGpt } from '../../skink/onboarding/SignInWithChatGpt';
import { useSavedOtari } from '../../skink/otari/useSavedOtari';
import { defineMessages, useIntl } from '../../i18n';
import { useFeatures } from '../../contexts/FeaturesContext';
import { formatGB } from '../../skink/localModels/catalog';
import {
  checkLocalModels,
  localCardSize,
  runsLocally,
  type LocalModelCheck,
} from '../../skink/localModels/localModelCheck';

// One array for "not loaded yet": useSavedOtari looks again whenever its list changes.
const NO_PROVIDERS: ProviderDetails[] = [];

const i18n = defineMessages({
  online: { id: 'providerSelector.online', defaultMessage: 'Online' },
  onlineDescription: {
    id: 'providerSelector.onlineRunBy',
    defaultMessage: 'Run by {operator}. Ready in seconds.',
  },
  onThisComputer: { id: 'providerSelector.onThisComputer', defaultMessage: 'On this computer' },
  onThisComputerDescription: {
    id: 'providerSelector.onThisComputerDescription',
    defaultMessage: 'Private. One download.',
  },
  onThisComputerDownloadSize: {
    id: 'providerSelector.onThisComputerDownloadSize',
    defaultMessage: 'Private. {size} download.',
  },
  onThisComputerTooSmall: {
    id: 'providerSelector.onThisComputerTooSmall',
    defaultMessage: 'Private. Needs a bigger computer.',
  },
  onThisComputerAlreadyHere: {
    id: 'providerSelector.onThisComputerAlreadyHere',
    defaultMessage: 'Private. Already on this computer.',
  },
  pickedLocal: {
    id: 'providerSelector.pickedLocal',
    defaultMessage: 'Picked because this computer can run it.',
  },
  yourAccount: { id: 'providerSelector.yourAccount', defaultMessage: 'Your account' },
  yourAccountDescription: {
    id: 'providerSelector.yourAccountDescription',
    defaultMessage: 'ChatGPT and others.',
  },
  selectProvider: {
    id: 'providerSelector.selectProvider',
    defaultMessage: 'Select a provider',
  },
  addCustomProvider: {
    id: 'providerSelector.addCustomProvider',
    defaultMessage: 'Add a custom provider',
  },
  addCustomProviderTitle: {
    id: 'providerSelector.addCustomProviderTitle',
    defaultMessage: 'Add Custom Provider',
  },
  searchesGoToKeenable: {
    id: 'providerSelector.searchesGoToKeenable',
    defaultMessage: 'Web searches go to Keenable, a search service.',
  },
  searchesGoToOtari: {
    id: 'providerSelector.searchesGoToOtari',
    defaultMessage: 'Web searches go to Otari.',
  },
});

// Who runs the hosted Otari that Online uses by default (distro/otari.md).
const ONLINE_OPERATOR = 'Mozilla.ai';

const OTARI = 'otari' as const;
const LOCAL_MODEL = 'local-model' as const;
const OWN_PROVIDER = 'own-provider' as const;

type SelectedPath = typeof OTARI | typeof LOCAL_MODEL | typeof OWN_PROVIDER;

interface ProviderOption {
  value: string;
  label: string;
  provider: ProviderDetails;
}

interface ProviderSelectorProps {
  onConfigured: (providerName: string, modelId?: string) => void | Promise<void>;
}

function ChoiceCard({
  selected,
  onSelect,
  icon,
  title,
  description,
  disabled = false,
}: {
  selected: boolean;
  onSelect: () => void;
  icon: ReactNode;
  title: string;
  description: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      disabled={disabled}
      onClick={onSelect}
      className={`flex flex-col items-start cursor-pointer p-4 border rounded-xl text-left transition-all duration-200 bg-background-muted ${
        selected
          ? 'border-blue-400'
          : 'border-border-default enabled:hover:border-blue-400 disabled:cursor-not-allowed disabled:opacity-60'
      }`}
    >
      {icon}
      <span className="font-medium text-text-default text-base block">{title}</span>
      <span className="text-text-muted text-sm mt-1 block">{description}</span>
    </button>
  );
}

export default function ProviderSelector({ onConfigured }: ProviderSelectorProps) {
  const intl = useIntl();
  const { localInference, isLoading: featuresLoading } = useFeatures();
  const [providerList, setProviderList] = useState<ProviderDetails[] | null>(null);
  const [selectedOption, setSelectedOption] = useState<ProviderOption | null>(null);
  // Only "On this computer" is ever picked for the user, once the check says
  // it suits; Online starts signing in, so only the user picks it.
  const [selectedPath, setSelectedPath] = useState<SelectedPath | null>(null);
  const [pickedLocal, setPickedLocal] = useState(false);
  const [localCheck, setLocalCheck] = useState<LocalModelCheck | null>(null);
  const userChoseRef = useRef(false);
  const [showMoreProviders, setShowMoreProviders] = useState(false);
  const [showCustomModal, setShowCustomModal] = useState(false);

  useEffect(() => {
    const load = async () => {
      try {
        const [listed, catalog] = await Promise.all([
          acpListSetupProviderDetails(),
          acpListCatalogProviderDetails(),
        ]);
        const names = new Set(listed.map((provider) => provider.name));
        setProviderList([...listed, ...catalog.filter((provider) => !names.has(provider.name))]);
      } catch (err) {
        console.error('Failed to fetch providers:', err);
        setProviderList([]);
      }
    };
    load();
  }, []);

  useEffect(() => {
    if (featuresLoading || !localInference) return;
    let cancelled = false;
    checkLocalModels().then(
      (check) => {
        if (cancelled) return;
        setLocalCheck(check);
        if (localCardSize(check).kind === 'too-small') {
          // The user may have picked this card before the check finished; it's off now.
          setSelectedPath((path) => (path === LOCAL_MODEL ? null : path));
        } else if (runsLocally(check) && !userChoseRef.current) {
          setSelectedPath(LOCAL_MODEL);
          setPickedLocal(true);
        }
      },
      (error) => {
        if (cancelled) return;
        console.error('Failed to check this computer for a local model:', error);
      }
    );
    return () => {
      cancelled = true;
    };
  }, [featuresLoading, localInference]);

  const localSize = localCheck ? localCardSize(localCheck) : null;
  const localTooSmall = localSize?.kind === 'too-small';
  const localDescription = () => {
    if (localSize?.kind === 'download') {
      return intl.formatMessage(i18n.onThisComputerDownloadSize, {
        size: formatGB(localSize.bytes),
      });
    }
    if (localSize?.kind === 'here') return intl.formatMessage(i18n.onThisComputerAlreadyHere);
    if (localTooSmall) return intl.formatMessage(i18n.onThisComputerTooSmall);
    return intl.formatMessage(i18n.onThisComputerDescription);
  };

  const canSignInWithChatGpt =
    providerList?.some((provider) => provider.name === CHATGPT_PROVIDER) ?? false;

  const otari = useSavedOtari(providerList ?? NO_PROVIDERS);
  const otariConnected = !!otari.saved;
  const searchesGoTo = intl.formatMessage(
    otariConnected ? i18n.searchesGoToOtari : i18n.searchesGoToKeenable
  );

  const options: ProviderOption[] = useMemo(() => {
    return [...(providerList ?? [])]
      .filter((provider) => provider.name !== CHATGPT_PROVIDER)
      .sort((a, b) => {
        if (a.featured !== b.featured) return Number(b.featured) - Number(a.featured);
        return a.metadata.display_name.localeCompare(b.metadata.display_name);
      })
      .map((provider) => ({
        value: provider.name,
        label: provider.metadata.display_name,
        provider,
      }));
  }, [providerList]);

  const fuzzyFilterOption = (option: { label: string; value: string }, inputValue: string) => {
    const normalize = (s: string) => s.toLowerCase().replace(/[\s_-]/g, '');
    return (
      normalize(option.label).includes(normalize(inputValue)) ||
      normalize(option.value).includes(normalize(inputValue))
    );
  };

  const choosePath = (path: SelectedPath) => {
    userChoseRef.current = true;
    setSelectedPath(path);
    setSelectedOption(null);
  };

  const handleProviderSelect = async (option: ProviderOption | null) => {
    if (option?.provider.provider_type === 'Catalog') {
      option = { ...option, provider: await acpGetProviderDetails(option.value) };
    }
    setSelectedOption(option);
  };

  const handleCreateCustomProvider = async (data: UpdateCustomProviderRequest) => {
    const result = await acpCreateCustomProviderFromRequest(data);
    setShowCustomModal(false);
    if (result.provider_name) {
      await onConfigured(result.provider_name);
    }
  };

  const selectedProvider = selectedOption?.provider ?? null;

  const providerPicker = (
    <>
      <Select
        options={options}
        value={selectedOption}
        onChange={(option) => handleProviderSelect(option as ProviderOption | null)}
        placeholder={intl.formatMessage(i18n.selectProvider)}
        isClearable
        isSearchable
        autoFocus
        filterOption={fuzzyFilterOption}
      />
      <button
        type="button"
        onClick={() => setShowCustomModal(true)}
        className={`flex items-center gap-1 ${LINK_CLASS}`}
      >
        <Plus size={14} />
        <span>{intl.formatMessage(i18n.addCustomProvider)}</span>
      </button>
      {selectedProvider && (
        <ProviderConfigForm
          key={selectedProvider.name}
          provider={selectedProvider}
          onConfigured={onConfigured}
        />
      )}
    </>
  );

  return (
    <div>
      <div className="mb-6">
        <div className={`grid ${localInference ? 'grid-cols-3' : 'grid-cols-2'} gap-3`}>
          <ChoiceCard
            selected={selectedPath === OTARI}
            onSelect={() => choosePath(OTARI)}
            icon={<Cloud size={20} className="text-text-muted mb-2" />}
            title={intl.formatMessage(i18n.online)}
            description={intl.formatMessage(i18n.onlineDescription, {
              operator: ONLINE_OPERATOR,
            })}
          />
          {localInference && (
            <ChoiceCard
              selected={selectedPath === LOCAL_MODEL}
              onSelect={() => choosePath(LOCAL_MODEL)}
              icon={<HardDrive size={20} className="text-text-muted mb-2" />}
              title={intl.formatMessage(i18n.onThisComputer)}
              description={localDescription()}
              disabled={localTooSmall}
            />
          )}
          <ChoiceCard
            selected={selectedPath === OWN_PROVIDER}
            onSelect={() => choosePath(OWN_PROVIDER)}
            icon={<UserRound size={20} className="text-text-muted mb-2" />}
            title={intl.formatMessage(i18n.yourAccount)}
            description={intl.formatMessage(i18n.yourAccountDescription)}
          />
        </div>
        {pickedLocal && selectedPath === LOCAL_MODEL && (
          <p className="text-text-muted text-sm mt-3">{intl.formatMessage(i18n.pickedLocal)}</p>
        )}
      </div>

      {selectedPath === OTARI && (
        <div className="animate-in fade-in slide-in-from-top-2 duration-300">
          <OtariConnect onConfigured={onConfigured} autoConnect />
        </div>
      )}

      {localInference && selectedPath === LOCAL_MODEL && (
        <div className="animate-in fade-in slide-in-from-top-2 duration-300">
          <SuggestedLocalModel
            initialCheck={localCheck ?? undefined}
            onConfigured={onConfigured}
            onChooseOtari={() => choosePath(OTARI)}
            otariConnected={otariConnected}
          />
        </div>
      )}

      {selectedPath === OWN_PROVIDER && providerList && (
        <div className="animate-in fade-in slide-in-from-top-2 duration-300 space-y-6">
          {canSignInWithChatGpt ? (
            <>
              <SignInWithChatGpt onConfigured={onConfigured} />
              <MoreOptions open={showMoreProviders} onOpenChange={setShowMoreProviders}>
                {providerPicker}
              </MoreOptions>
            </>
          ) : (
            <div className="space-y-4">{providerPicker}</div>
          )}
          <p className="text-text-muted text-sm">{searchesGoTo}</p>
        </div>
      )}

      <Dialog open={showCustomModal} onOpenChange={setShowCustomModal}>
        <DialogContent className="sm:max-w-[600px] max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{intl.formatMessage(i18n.addCustomProviderTitle)}</DialogTitle>
          </DialogHeader>
          <CustomProviderForm
            initialData={null}
            isEditable={true}
            onSubmit={handleCreateCustomProvider}
            onCancel={() => setShowCustomModal(false)}
          />
        </DialogContent>
      </Dialog>
    </div>
  );
}
