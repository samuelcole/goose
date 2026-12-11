import { useState, useEffect, useMemo, type ReactNode } from 'react';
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
import { defineMessages, useIntl } from '../../i18n';
import { useFeatures } from '../../contexts/FeaturesContext';

const i18n = defineMessages({
  online: { id: 'providerSelector.online', defaultMessage: 'Online' },
  onlineDescription: {
    id: 'providerSelector.onlineDescription',
    defaultMessage: 'Ready in seconds.',
  },
  onThisComputer: { id: 'providerSelector.onThisComputer', defaultMessage: 'On this computer' },
  onThisComputerDescription: {
    id: 'providerSelector.onThisComputerDescription',
    defaultMessage: 'Private. One download.',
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
});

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
}: {
  selected: boolean;
  onSelect: () => void;
  icon: ReactNode;
  title: string;
  description: string;
}) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={onSelect}
      className={`cursor-pointer p-4 border rounded-xl text-left transition-all duration-200 bg-background-muted ${
        selected ? 'border-blue-400' : 'border-border-default hover:border-blue-400'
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
  const { localInference } = useFeatures();
  const [providerList, setProviderList] = useState<ProviderDetails[] | null>(null);
  const [selectedOption, setSelectedOption] = useState<ProviderOption | null>(null);
  // Skink's default path is Otari (distro/otari.md).
  const [selectedPath, setSelectedPath] = useState<SelectedPath>(OTARI);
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

  const canSignInWithChatGpt =
    providerList?.some((provider) => provider.name === CHATGPT_PROVIDER) ?? false;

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
      <div className={`grid ${localInference ? 'grid-cols-3' : 'grid-cols-2'} gap-3 mb-6`}>
        <ChoiceCard
          selected={selectedPath === OTARI}
          onSelect={() => choosePath(OTARI)}
          icon={<Cloud size={20} className="text-text-muted mb-2" />}
          title={intl.formatMessage(i18n.online)}
          description={intl.formatMessage(i18n.onlineDescription)}
        />
        {localInference && (
          <ChoiceCard
            selected={selectedPath === LOCAL_MODEL}
            onSelect={() => choosePath(LOCAL_MODEL)}
            icon={<HardDrive size={20} className="text-text-muted mb-2" />}
            title={intl.formatMessage(i18n.onThisComputer)}
            description={intl.formatMessage(i18n.onThisComputerDescription)}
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

      {selectedPath === OTARI && (
        <div className="animate-in fade-in slide-in-from-top-2 duration-300">
          <OtariConnect onConfigured={onConfigured} />
        </div>
      )}

      {localInference && selectedPath === LOCAL_MODEL && (
        <div className="animate-in fade-in slide-in-from-top-2 duration-300">
          <SuggestedLocalModel
            onConfigured={onConfigured}
            onChooseOtari={() => choosePath(OTARI)}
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
