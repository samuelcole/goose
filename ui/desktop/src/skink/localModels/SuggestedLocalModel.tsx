// Onboarding's "Use a Local Model" path (SKK-134): one suggestion that fits
// this computer, in plain words, with one button. No model IDs,
// quantization names or Hugging Face search here; that search stays in
// Settings > Local models.
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  downloadHfModel,
  getLocalModelDownloadProgress,
  cancelLocalModelDownload,
  type DownloadProgress,
  type LocalModelResponse,
} from '../../acp/local-inference';
import { acpEnableProvider, acpSaveProviderConfig } from '../../acp/providers';
import { defineMessages, useIntl } from '../../i18n';
import { errorMessage as formatErrorMessage } from '../../utils/conversionUtils';
import {
  formatGB,
  OLLAMA_ALLOWLIST,
  OLLAMA_URL,
  plainModelName,
  type SuggestionResult,
} from './catalog';
import { checkLocalModels, type LocalModelCheck } from './localModelCheck';

const i18n = defineMessages({
  checkingMachine: {
    id: 'skinkLocalModels.checkingMachine',
    defaultMessage: 'Checking this computer…',
  },
  failedToLoad: {
    id: 'skinkLocalModels.failedToLoad',
    defaultMessage: 'Could not check this computer for a model that fits. Try again.',
  },
  tryAgain: {
    id: 'skinkLocalModels.tryAgain',
    defaultMessage: 'Try Again',
  },
  alreadyDownloaded: {
    id: 'skinkLocalModels.alreadyDownloaded',
    defaultMessage: 'Already downloaded and ready to use.',
  },
  useDownloaded: {
    id: 'skinkLocalModels.useDownloaded',
    defaultMessage: 'Use {modelId}',
  },
  ollamaAlready: {
    id: 'skinkLocalModels.ollamaAlready',
    defaultMessage: 'Already on this computer.',
  },
  useOllamaModel: {
    id: 'skinkLocalModels.useOllamaModel',
    defaultMessage: 'Use {modelName}',
  },
  runsPrivately: {
    id: 'skinkLocalModels.runsPrivately',
    defaultMessage: 'Runs privately on this computer.',
  },
  searchesGoToKeenable: {
    id: 'skinkLocalModels.searchesGoToKeenable',
    defaultMessage: 'Web searches go to Keenable, a search service.',
  },
  searchesGoToOtari: {
    id: 'skinkLocalModels.searchesGoToOtari',
    defaultMessage: 'Web searches go to Otari.',
  },
  downloadSize: {
    id: 'skinkLocalModels.downloadSize',
    defaultMessage: '{size} download',
  },
  downloadAndUse: {
    id: 'skinkLocalModels.downloadAndUse',
    defaultMessage: 'Download and use',
  },
  orDownloadInstead: {
    id: 'skinkLocalModels.orDownloadInstead',
    defaultMessage: 'Or, download a model that fits this computer:',
  },
  tooSmall: {
    id: 'skinkLocalModels.tooSmall',
    defaultMessage: 'A local assistant would likely feel slow and unreliable on this computer.',
  },
  useOtariInstead: {
    id: 'skinkLocalModels.useOtariInstead',
    defaultMessage: 'Go online instead',
  },
  lowDisk: {
    id: 'skinkLocalModels.lowDisk',
    defaultMessage: 'This model needs about {gb} GB free to download it.',
  },
  downloading: {
    id: 'skinkLocalModels.downloading',
    defaultMessage: 'Downloading {modelName}',
  },
  startingDownload: {
    id: 'skinkLocalModels.startingDownload',
    defaultMessage: 'Starting download...',
  },
  cancelDownload: {
    id: 'skinkLocalModels.cancelDownload',
    defaultMessage: 'Cancel Download',
  },
  failedToStartDownload: {
    id: 'skinkLocalModels.failedToStartDownload',
    defaultMessage: 'Failed to start the download. Try again.',
  },
  lostConnection: {
    id: 'skinkLocalModels.lostConnection',
    defaultMessage: 'Lost connection to the download. Try again.',
  },
  downloadFailed: {
    id: 'skinkLocalModels.downloadFailed',
    defaultMessage: 'The download failed.',
  },
  downloadedOfTotal: {
    id: 'skinkLocalModels.downloadedOfTotal',
    defaultMessage: '{downloaded} of {total}',
  },
  timeRemaining: {
    id: 'skinkLocalModels.timeRemaining',
    defaultMessage: 'About {time} remaining',
  },
});

interface SuggestedLocalModelProps {
  onConfigured: (providerName: string, modelId: string) => void | Promise<void>;
  onChooseOtari: () => void;
  // The welcome screen's own check, so this panel doesn't check again.
  initialCheck?: LocalModelCheck;
  // Whether Otari is already connected: searches go there, not to Keenable,
  // whichever model this panel sets up.
  otariConnected?: boolean;
}

const GiB = 1024 ** 3;

const formatBytes = (bytes: number): string => {
  if (bytes < 1024) return `${bytes}B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)}KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(0)}MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)}GB`;
};

type Phase = 'loading' | 'ready' | 'downloading' | 'error';

export default function SuggestedLocalModel({
  onConfigured,
  onChooseOtari,
  initialCheck,
  otariConnected = false,
}: SuggestedLocalModelProps) {
  const intl = useIntl();
  const [phase, setPhase] = useState<Phase>(() => {
    if (!initialCheck) return 'loading';
    return initialCheck.activeDownloadId ? 'downloading' : 'ready';
  });
  const [downloaded, setDownloaded] = useState<LocalModelResponse | null>(
    initialCheck?.downloaded ?? null
  );
  const [ollamaModel, setOllamaModel] = useState<string | null>(initialCheck?.ollamaModel ?? null);
  const [suggestion, setSuggestion] = useState<SuggestionResult | null>(
    initialCheck?.suggestion ?? null
  );
  const [downloadModelId, setDownloadModelId] = useState<string | null>(
    initialCheck?.activeDownloadId ?? null
  );
  const [downloadProgress, setDownloadProgress] = useState<DownloadProgress | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const searchesGoTo = intl.formatMessage(
    otariConnected ? i18n.searchesGoToOtari : i18n.searchesGoToKeenable
  );

  const cleanup = useCallback(() => {
    if (pollRef.current) {
      clearInterval(pollRef.current);
      pollRef.current = null;
    }
  }, []);

  useEffect(() => cleanup, [cleanup]);

  const finishSetup = useCallback(
    async (providerName: string, modelId: string) => {
      try {
        if (providerName === 'ollama') {
          // goose won't select a provider it considers unconfigured.
          await acpSaveProviderConfig('ollama', [{ key: 'OLLAMA_HOST', value: OLLAMA_URL }]);
          await acpEnableProvider('ollama');
        }
        await onConfigured(providerName, modelId);
      } catch (error) {
        console.error('Failed to finish local model setup:', error);
        setErrorMessage(formatErrorMessage(error));
        setPhase('error');
      }
    },
    [onConfigured]
  );

  const pollDownload = useCallback(
    (modelId: string) => {
      cleanup();
      pollRef.current = setInterval(async () => {
        try {
          const progress = await getLocalModelDownloadProgress(modelId);
          if (!progress) {
            cleanup();
            setErrorMessage(intl.formatMessage(i18n.lostConnection));
            setPhase('error');
            return;
          }

          setDownloadProgress(progress);
          if (progress.status === 'completed') {
            cleanup();
            await finishSetup('local', modelId);
          } else if (progress.status === 'failed') {
            cleanup();
            setErrorMessage(progress.error || intl.formatMessage(i18n.downloadFailed));
            setPhase('error');
          } else if (progress.status === 'cancelled') {
            cleanup();
            setPhase('ready');
          }
        } catch {
          cleanup();
          setErrorMessage(intl.formatMessage(i18n.lostConnection));
          setPhase('error');
        }
      }, 500);
    },
    [cleanup, finishSetup, intl]
  );

  const apply = useCallback(
    (check: LocalModelCheck) => {
      if (check.activeDownloadId) {
        setDownloadModelId(check.activeDownloadId);
        setPhase('downloading');
        pollDownload(check.activeDownloadId);
        return;
      }
      setDownloaded(check.downloaded);
      setOllamaModel(check.ollamaModel);
      setSuggestion(check.suggestion);
      setPhase('ready');
    },
    [pollDownload]
  );

  const load = useCallback(async () => {
    setPhase('loading');
    setErrorMessage(null);
    try {
      apply(await checkLocalModels());
    } catch (error) {
      console.error('Failed to load local model suggestions:', error);
      setErrorMessage(intl.formatMessage(i18n.failedToLoad));
      setPhase('error');
    }
  }, [apply, intl]);

  useEffect(() => {
    if (initialCheck) {
      apply(initialCheck);
    } else {
      void load();
    }
    // Runs once on mount; retrying is done through the Try Again button.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const startDownload = async (spec: string) => {
    setPhase('downloading');
    setDownloadProgress(null);
    setErrorMessage(null);
    try {
      const modelId = await downloadHfModel({ spec });
      setDownloadModelId(modelId);
      pollDownload(modelId);
    } catch (error) {
      console.error('Failed to start download:', error);
      setErrorMessage(intl.formatMessage(i18n.failedToStartDownload));
      setPhase('error');
    }
  };

  const handleCancelDownload = async () => {
    if (phase !== 'downloading' || !downloadModelId) return;
    cleanup();
    try {
      await cancelLocalModelDownload(downloadModelId);
    } catch {
      // best-effort
    }
    setDownloadProgress(null);
    await load();
  };

  if (phase === 'loading') {
    return (
      <div className="flex flex-col items-center justify-center py-16">
        <div className="animate-spin rounded-full h-8 w-8 border-t-2 border-b-2 border-text-muted mb-4"></div>
        <p className="text-text-muted text-sm">{intl.formatMessage(i18n.checkingMachine)}</p>
      </div>
    );
  }

  if (phase === 'error') {
    return (
      <div className="p-4 border rounded-xl bg-background-muted space-y-3">
        <div className="border border-red-300 dark:border-red-700 bg-red-50 dark:bg-red-900/20 rounded-lg p-3">
          <p className="text-sm text-red-700 dark:text-red-400">{errorMessage}</p>
        </div>
        <button
          onClick={() => void load()}
          className="w-full px-4 py-2 bg-transparent border rounded-lg text-text-default text-sm font-medium hover:bg-background-muted/80 transition-colors"
        >
          {intl.formatMessage(i18n.tryAgain)}
        </button>
      </div>
    );
  }

  if (phase === 'downloading') {
    const modelName = downloadModelId ? plainModelName(downloadModelId) : '';
    return (
      <div className="p-4 border rounded-xl bg-background-muted space-y-3">
        <div className="border border-border-subtle rounded-lg p-4 bg-background-default">
          <p className="font-medium text-text-default text-sm mb-3">
            {intl.formatMessage(i18n.downloading, { modelName })}
          </p>

          {downloadProgress ? (
            <div className="space-y-2">
              <div className="w-full bg-background-subtle rounded-full h-2 overflow-hidden">
                <div
                  className="bg-blue-500 h-2 rounded-full transition-all duration-500 ease-out"
                  style={{ width: `${downloadProgress.progressPercent}%` }}
                />
              </div>

              <div className="flex justify-between text-xs text-text-muted">
                <span>
                  {intl.formatMessage(i18n.downloadedOfTotal, {
                    downloaded: formatBytes(downloadProgress.bytesDownloaded),
                    total: formatBytes(downloadProgress.totalBytes),
                  })}
                </span>
                <span>{downloadProgress.progressPercent.toFixed(0)}%</span>
              </div>

              <div className="flex justify-between text-xs text-text-muted">
                {downloadProgress.speedBps ? (
                  <span>{formatBytes(downloadProgress.speedBps)}/s</span>
                ) : (
                  <span />
                )}
                {downloadProgress.etaSeconds != null && downloadProgress.etaSeconds > 0 && (
                  <span>
                    {intl.formatMessage(i18n.timeRemaining, {
                      time:
                        downloadProgress.etaSeconds < 60
                          ? `${Math.round(downloadProgress.etaSeconds)}s`
                          : `${Math.round(downloadProgress.etaSeconds / 60)}m`,
                    })}
                  </span>
                )}
              </div>
            </div>
          ) : (
            <div className="flex items-center gap-3">
              <div className="animate-spin rounded-full h-4 w-4 border-t-2 border-b-2 border-text-muted"></div>
              <span className="text-sm text-text-muted">
                {intl.formatMessage(i18n.startingDownload)}
              </span>
            </div>
          )}
        </div>

        <button
          onClick={() => void handleCancelDownload()}
          className="w-full px-4 py-2.5 bg-transparent text-text-muted border rounded-lg text-sm hover:bg-background-default/80 transition-colors"
        >
          {intl.formatMessage(i18n.cancelDownload)}
        </button>
      </div>
    );
  }

  // phase === 'ready'
  if (downloaded) {
    return (
      <div className="p-4 border rounded-xl bg-background-muted space-y-3">
        <p className="text-sm text-text-muted">{intl.formatMessage(i18n.alreadyDownloaded)}</p>
        <p className="text-sm text-text-muted">{searchesGoTo}</p>
        <button
          onClick={() => void finishSetup('local', downloaded.id)}
          className="w-full px-4 py-2.5 bg-blue-600 rounded-lg text-white text-sm font-medium transition-colors hover:bg-blue-700 cursor-pointer"
        >
          {intl.formatMessage(i18n.useDownloaded, { modelId: plainModelName(downloaded.id) })}
        </button>
      </div>
    );
  }

  const suggestionCard = suggestion?.kind === 'suggest' && (
    <div className="p-4 border rounded-xl bg-background-muted space-y-3">
      <div>
        <span className="font-medium text-text-default text-base block">
          {suggestion.model.name}
        </span>
        <p className="text-text-muted text-sm mt-1">{intl.formatMessage(i18n.runsPrivately)}</p>
        {!ollamaModel && <p className="text-text-muted text-sm">{searchesGoTo}</p>}
        <p className="text-text-muted text-sm">
          {intl.formatMessage(i18n.downloadSize, {
            size: formatGB(suggestion.model.downloadBytes),
          })}
        </p>
      </div>
      <button
        onClick={() => void startDownload(suggestion.model.spec)}
        className="w-full px-4 py-2.5 bg-blue-600 rounded-lg text-white text-sm font-medium transition-colors hover:bg-blue-700 cursor-pointer"
      >
        {intl.formatMessage(i18n.downloadAndUse)}
      </button>
    </div>
  );

  if (ollamaModel) {
    const sameAsOllama =
      suggestion?.kind === 'suggest' && suggestion.model.name === OLLAMA_ALLOWLIST[ollamaModel];
    return (
      <div className="space-y-3">
        <div className="p-4 border rounded-xl bg-background-muted space-y-3">
          <p className="text-sm text-text-muted">{intl.formatMessage(i18n.ollamaAlready)}</p>
          <p className="text-sm text-text-muted">{searchesGoTo}</p>
          <button
            onClick={() => void finishSetup('ollama', ollamaModel)}
            className="w-full px-4 py-2.5 bg-blue-600 rounded-lg text-white text-sm font-medium transition-colors hover:bg-blue-700 cursor-pointer"
          >
            {intl.formatMessage(i18n.useOllamaModel, { modelName: OLLAMA_ALLOWLIST[ollamaModel] })}
          </button>
        </div>
        {suggestionCard && !sameAsOllama && (
          <div className="space-y-2">
            <p className="text-sm text-text-muted">{intl.formatMessage(i18n.orDownloadInstead)}</p>
            {suggestionCard}
          </div>
        )}
      </div>
    );
  }

  if (suggestion?.kind === 'too-small') {
    return (
      <div className="p-4 border rounded-xl bg-background-muted space-y-3">
        <p className="text-sm text-text-muted">{intl.formatMessage(i18n.tooSmall)}</p>
        <button
          onClick={onChooseOtari}
          className="w-full px-4 py-2.5 bg-blue-600 rounded-lg text-white text-sm font-medium transition-colors hover:bg-blue-700 cursor-pointer"
        >
          {intl.formatMessage(i18n.useOtariInstead)}
        </button>
      </div>
    );
  }

  if (suggestion?.kind === 'low-disk') {
    return (
      <div className="p-4 border rounded-xl bg-background-muted space-y-3">
        <p className="text-sm text-text-muted">
          {intl.formatMessage(i18n.lowDisk, { gb: Math.round(suggestion.neededBytes / GiB) })}
        </p>
        <button
          onClick={onChooseOtari}
          className="w-full px-4 py-2.5 bg-blue-600 rounded-lg text-white text-sm font-medium transition-colors hover:bg-blue-700 cursor-pointer"
        >
          {intl.formatMessage(i18n.useOtariInstead)}
        </button>
      </div>
    );
  }

  return suggestionCard ?? null;
}
