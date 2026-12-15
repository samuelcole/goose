import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { IntlTestWrapper } from '../../i18n/test-utils';
import { chooseSuggestion, OLLAMA_ALLOWLIST } from './catalog';

const GiB = 1024 ** 3;

const localInference = vi.hoisted(() => ({
  listLocalModels: vi.fn(),
  downloadHfModel: vi.fn(),
  getLocalModelDownloadProgress: vi.fn(),
  cancelLocalModelDownload: vi.fn(),
}));
vi.mock('../../acp/local-inference', () => localInference);

const acpProviders = vi.hoisted(() => ({
  acpSaveProviderConfig: vi.fn(),
  acpEnableProvider: vi.fn(),
}));
vi.mock('../../acp/providers', () => acpProviders);

import SuggestedLocalModel from './SuggestedLocalModel';

const FITS_LARGEST = { totalMemoryBytes: 1024 * GiB, freeDiskBytes: 1024 * GiB };
const TOO_SMALL_MACHINE = { totalMemoryBytes: 1, freeDiskBytes: 1024 * GiB };
const LOW_DISK_MACHINE = { totalMemoryBytes: 1024 * GiB, freeDiskBytes: 1 };

let localModels: { machineInfo: ReturnType<typeof vi.fn>; ollamaModels: ReturnType<typeof vi.fn> };

beforeEach(() => {
  vi.clearAllMocks();
  localInference.listLocalModels.mockResolvedValue([]);
  localModels = {
    machineInfo: vi.fn().mockResolvedValue(FITS_LARGEST),
    ollamaModels: vi.fn().mockResolvedValue([]),
  };
  (window.electron as unknown as { localModels: typeof localModels }).localModels = localModels;
});

function renderPicker({ otariConnected = false }: { otariConnected?: boolean } = {}) {
  const onConfigured = vi.fn();
  const onChooseOtari = vi.fn();
  render(
    <SuggestedLocalModel
      onConfigured={onConfigured}
      onChooseOtari={onChooseOtari}
      otariConnected={otariConnected}
    />,
    { wrapper: IntlTestWrapper }
  );
  return { onConfigured, onChooseOtari, user: userEvent.setup() };
}

describe('SuggestedLocalModel', () => {
  it('suggests one model that fits this computer, with no Hugging Face search', async () => {
    const suggestion = chooseSuggestion(FITS_LARGEST);
    if (suggestion.kind !== 'suggest') throw new Error('expected a fitting suggestion');
    localInference.downloadHfModel.mockResolvedValue(suggestion.model.spec);
    const { user, onConfigured: _onConfigured } = renderPicker();

    expect(await screen.findByText(suggestion.model.name)).toBeInTheDocument();
    expect(screen.getByText(/GB download/)).toBeInTheDocument();
    expect(screen.getByText('Web searches go to Keenable, a search service.')).toBeInTheDocument();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(screen.queryByText(/hugging face/i)).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Download and use/i }));
    expect(localInference.downloadHfModel).toHaveBeenCalledWith({ spec: suggestion.model.spec });
  });

  it('says this computer is too small and offers Otari instead', async () => {
    localModels.machineInfo.mockResolvedValue(TOO_SMALL_MACHINE);
    const { user, onChooseOtari } = renderPicker();

    expect(await screen.findByText(/slow and unreliable on this computer/i)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Go online instead/i }));
    expect(onChooseOtari).toHaveBeenCalled();
  });

  it('says how much free space is needed when disk is low, and offers Otari instead', async () => {
    localModels.machineInfo.mockResolvedValue(LOW_DISK_MACHINE);
    const { user, onChooseOtari } = renderPicker();

    const suggestion = chooseSuggestion(LOW_DISK_MACHINE);
    if (suggestion.kind !== 'low-disk') throw new Error('expected a low-disk result');
    const neededGb = Math.round(suggestion.neededBytes / GiB);
    expect(await screen.findByText(new RegExp(`${neededGb}\\s*GB`))).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Go online instead/i }));
    expect(onChooseOtari).toHaveBeenCalled();
  });

  it('offers an already-installed Ollama model from the allowlist, by its plain name', async () => {
    const [allowed, plainName] = Object.entries(OLLAMA_ALLOWLIST)[0];
    localModels.ollamaModels.mockResolvedValue([allowed]);
    const { user, onConfigured } = renderPicker();

    const button = await screen.findByRole('button', { name: `Use ${plainName}` });
    expect(screen.queryByText(allowed, { exact: false })).not.toBeInTheDocument();
    expect(screen.getByText('Already on this computer.')).toBeInTheDocument();
    expect(screen.getByText('Web searches go to Keenable, a search service.')).toBeInTheDocument();
    expect(screen.queryByText(/Ollama/)).not.toBeInTheDocument();
    await user.click(button);
    expect(onConfigured).toHaveBeenCalledWith('ollama', allowed);
  });

  it("sets up goose's Ollama provider before using an installed Ollama model", async () => {
    const [allowed, plainName] = Object.entries(OLLAMA_ALLOWLIST)[0];
    localModels.ollamaModels.mockResolvedValue([allowed]);
    const calls: string[] = [];
    acpProviders.acpSaveProviderConfig.mockImplementation(async () => void calls.push('save'));
    acpProviders.acpEnableProvider.mockImplementation(async () => void calls.push('enable'));
    const { user, onConfigured } = renderPicker();
    onConfigured.mockImplementation(async () => void calls.push('configured'));

    await user.click(await screen.findByRole('button', { name: `Use ${plainName}` }));
    await waitFor(() => expect(onConfigured).toHaveBeenCalled());
    expect(acpProviders.acpSaveProviderConfig).toHaveBeenCalledWith('ollama', [
      { key: 'OLLAMA_HOST', value: 'http://127.0.0.1:11434' },
    ]);
    expect(acpProviders.acpEnableProvider).toHaveBeenCalledWith('ollama');
    expect(calls).toEqual(['save', 'enable', 'configured']);
  });

  it('does not offer to download the same model Ollama already has', async () => {
    const suggestion = chooseSuggestion(FITS_LARGEST);
    if (suggestion.kind !== 'suggest') throw new Error('expected a fitting suggestion');
    const sameModel = 'same-as-suggestion:test';
    OLLAMA_ALLOWLIST[sameModel] = suggestion.model.name;
    try {
      localModels.ollamaModels.mockResolvedValue([sameModel]);
      renderPicker();

      await screen.findByRole('button', { name: `Use ${suggestion.model.name}` });
      expect(screen.queryByRole('button', { name: /Download and use/i })).not.toBeInTheDocument();
    } finally {
      delete OLLAMA_ALLOWLIST[sameModel];
    }
  });

  it('offers the suggested download too when Ollama has a different model', async () => {
    const [allowed, plainName] = Object.entries(OLLAMA_ALLOWLIST)[0];
    const suggestion = chooseSuggestion(FITS_LARGEST);
    if (suggestion.kind !== 'suggest') throw new Error('expected a fitting suggestion');
    expect(suggestion.model.name).not.toBe(plainName);
    localModels.ollamaModels.mockResolvedValue([allowed]);
    renderPicker();

    await screen.findByRole('button', { name: `Use ${plainName}` });
    expect(screen.getByRole('button', { name: /Download and use/i })).toBeInTheDocument();
    expect(screen.getByText(suggestion.model.name, { exact: false })).toBeInTheDocument();
    expect(screen.getAllByText('Web searches go to Keenable, a search service.')).toHaveLength(1);
  });

  it('does not offer an Ollama model that is not on the allowlist', async () => {
    const notAllowed = 'totally-unvetted-model:999b';
    expect(Object.keys(OLLAMA_ALLOWLIST)).not.toContain(notAllowed);
    localModels.ollamaModels.mockResolvedValue([notAllowed]);
    renderPicker();

    await screen.findByRole('button', { name: /Download and use/i });
    expect(screen.queryByText(notAllowed)).not.toBeInTheDocument();
  });

  it('offers an already-downloaded suggested model first, ahead of Ollama', async () => {
    const suggestion = chooseSuggestion(FITS_LARGEST);
    if (suggestion.kind !== 'suggest') throw new Error('expected a fitting suggestion');
    localInference.listLocalModels.mockResolvedValue([
      { id: suggestion.model.spec, status: { state: 'Downloaded' } },
    ]);
    localModels.ollamaModels.mockResolvedValue(Object.keys(OLLAMA_ALLOWLIST));
    const { user, onConfigured } = renderPicker();

    await screen.findByText(/Already downloaded/i);
    expect(screen.queryByText(/Ollama/)).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: `Use ${suggestion.model.name}` }));
    expect(onConfigured).toHaveBeenCalledWith('local', suggestion.model.spec);
  });

  it('does not follow a running download of a model Skink does not suggest', async () => {
    localInference.listLocalModels.mockResolvedValue([
      { id: 'someone/Other-Model-GGUF:Q8_0', status: { state: 'Downloading' } },
    ]);
    renderPicker();

    await screen.findByRole('button', { name: /Download and use/i });
    expect(screen.queryByText(/Other-Model/)).not.toBeInTheDocument();
  });

  it('never offers a downloaded model Skink does not suggest, so no model ID is shown', async () => {
    localInference.listLocalModels.mockResolvedValue([
      { id: 'someone/Other-Model-GGUF:Q8_0', status: { state: 'Downloaded' } },
    ]);
    renderPicker();

    await screen.findByRole('button', { name: /Download and use/i });
    expect(screen.queryByText(/Other-Model/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Already downloaded/i)).not.toBeInTheDocument();
  });

  it('polls and finishes when a download already in progress completes', async () => {
    const suggestion = chooseSuggestion(FITS_LARGEST);
    if (suggestion.kind !== 'suggest') throw new Error('expected a fitting suggestion');
    localInference.listLocalModels.mockResolvedValue([
      { id: suggestion.model.spec, status: { state: 'Downloading' } },
    ]);
    localInference.getLocalModelDownloadProgress.mockResolvedValue({
      status: 'completed',
      bytesDownloaded: 10,
      totalBytes: 10,
      progressPercent: 100,
    });
    const { onConfigured } = renderPicker();

    await waitFor(() => expect(onConfigured).toHaveBeenCalledWith('local', suggestion.model.spec));
  });

  it('names a suggested model in plain words while it downloads, never by its ID', async () => {
    const suggestion = chooseSuggestion(FITS_LARGEST);
    if (suggestion.kind !== 'suggest') throw new Error('expected a fitting suggestion');
    localInference.downloadHfModel.mockResolvedValue(suggestion.model.spec);
    localInference.getLocalModelDownloadProgress.mockResolvedValue({
      status: 'downloading',
      bytesDownloaded: 1 * GiB,
      totalBytes: 4 * GiB,
      progressPercent: 25,
      etaSeconds: 120,
    });
    const { user } = renderPicker();

    await user.click(await screen.findByRole('button', { name: /Download and use/i }));
    expect(await screen.findByText(`Downloading ${suggestion.model.name}`)).toBeInTheDocument();
    await screen.findByText(/remaining/);
    expect(screen.queryByText(suggestion.model.spec, { exact: false })).not.toBeInTheDocument();
  });

  it('names an already-downloaded suggested model in plain words', async () => {
    const suggestion = chooseSuggestion(FITS_LARGEST);
    if (suggestion.kind !== 'suggest') throw new Error('expected a fitting suggestion');
    localInference.listLocalModels.mockResolvedValue([
      { id: suggestion.model.spec, status: { state: 'Downloaded' } },
    ]);
    const { user, onConfigured } = renderPicker();

    await user.click(await screen.findByRole('button', { name: `Use ${suggestion.model.name}` }));
    expect(onConfigured).toHaveBeenCalledWith('local', suggestion.model.spec);
  });

  it('shows the suggestion again after cancelling a download that was already running', async () => {
    const suggestion = chooseSuggestion(FITS_LARGEST);
    if (suggestion.kind !== 'suggest') throw new Error('expected a fitting suggestion');
    localInference.listLocalModels
      .mockResolvedValueOnce([{ id: suggestion.model.spec, status: { state: 'Downloading' } }])
      .mockResolvedValue([]);
    localInference.getLocalModelDownloadProgress.mockResolvedValue({
      status: 'downloading',
      bytesDownloaded: 1 * GiB,
      totalBytes: 4 * GiB,
      progressPercent: 25,
    });
    localInference.cancelLocalModelDownload.mockResolvedValue(undefined);
    const { user } = renderPicker();

    await user.click(await screen.findByRole('button', { name: /Cancel Download/i }));
    expect(await screen.findByRole('button', { name: /Download and use/i })).toBeInTheDocument();
  });

  it('says searches go to Otari instead of Keenable, when Otari is already connected', async () => {
    const suggestion = chooseSuggestion(FITS_LARGEST);
    if (suggestion.kind !== 'suggest') throw new Error('expected a fitting suggestion');
    renderPicker({ otariConnected: true });

    expect(await screen.findByText('Web searches go to Otari.')).toBeInTheDocument();
    expect(screen.queryByText(/go to Keenable/)).not.toBeInTheDocument();
  });

  it('says Otari, not Keenable, for an already-downloaded model when Otari is connected', async () => {
    const suggestion = chooseSuggestion(FITS_LARGEST);
    if (suggestion.kind !== 'suggest') throw new Error('expected a fitting suggestion');
    localInference.listLocalModels.mockResolvedValue([
      { id: suggestion.model.spec, status: { state: 'Downloaded' } },
    ]);
    renderPicker({ otariConnected: true });

    await screen.findByText(/Already downloaded/i);
    expect(screen.getByText('Web searches go to Otari.')).toBeInTheDocument();
    expect(screen.queryByText(/go to Keenable/)).not.toBeInTheDocument();
  });

  it('says Otari, not Keenable, for an Ollama model already here, when Otari is connected', async () => {
    const [allowed] = Object.entries(OLLAMA_ALLOWLIST)[0];
    localModels.ollamaModels.mockResolvedValue([allowed]);
    renderPicker({ otariConnected: true });

    await screen.findByText('Already on this computer.');
    expect(screen.getByText('Web searches go to Otari.')).toBeInTheDocument();
    expect(screen.queryByText(/go to Keenable/)).not.toBeInTheDocument();
  });

  it('uses a check it was handed instead of checking this computer again', async () => {
    const suggestion = chooseSuggestion(FITS_LARGEST);
    if (suggestion.kind !== 'suggest') throw new Error('expected a fitting suggestion');
    const onChooseOtari = vi.fn();
    render(
      <SuggestedLocalModel
        onConfigured={vi.fn()}
        onChooseOtari={onChooseOtari}
        initialCheck={{ downloaded: null, activeDownloadId: null, ollamaModel: null, suggestion }}
      />,
      { wrapper: IntlTestWrapper }
    );

    expect(screen.getByText(suggestion.model.name)).toBeInTheDocument();
    expect(screen.queryByText(/Checking this computer/)).not.toBeInTheDocument();
    expect(localModels.machineInfo).not.toHaveBeenCalled();
    expect(localModels.ollamaModels).not.toHaveBeenCalled();
    expect(localInference.listLocalModels).not.toHaveBeenCalled();
  });
});
