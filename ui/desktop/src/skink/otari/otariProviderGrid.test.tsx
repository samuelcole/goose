// Otari's card in the upstream provider grid (components/settings/providers).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { IntlTestWrapper } from '../../i18n/test-utils';
import type { ProviderDetails } from '../../types/providers';

vi.mock('../../acp/providers', () => ({
  acpCreateCustomProviderFromRequest: vi.fn(),
  acpListCatalogProviderDetails: vi.fn().mockResolvedValue([]),
  acpGetCustomProvider: vi.fn().mockResolvedValue({
    provider: { apiUrl: 'https://otari.ai/api/v1/chat/completions' },
  }),
  acpDeleteCustomProvider: vi.fn(),
  acpUpdateCustomProviderFromRequest: vi.fn(),
  acpSaveDefaults: vi.fn(),
  acpReadDefaults: vi.fn().mockResolvedValue({ providerId: 'anthropic', modelId: 'claude' }),
}));
vi.mock('../../components/ModelAndProviderContext', () => ({
  useModelAndProvider: () => ({
    getCurrentModelAndProvider: vi.fn(),
    refreshCurrentModelAndProvider: vi.fn(),
  }),
}));
vi.mock('../../components/settings/providers/subcomponents/ProviderCard', () => ({
  ProviderCard: ({ provider }: { provider: ProviderDetails }) => (
    <div>{provider.metadata.display_name}</div>
  ),
}));

import ProviderGrid from '../../components/settings/providers/ProviderGrid';

const anthropic = {
  name: 'anthropic',
  is_configured: true,
  metadata: { display_name: 'Anthropic', description: 'Claude models' },
} as unknown as ProviderDetails;

beforeEach(() => {
  (window.electron as unknown as { otari: unknown }).otari = {
    keyInfo: vi.fn().mockResolvedValue({ revocable: false, manageable: false }),
  };
});

const savedOtari = {
  name: 'custom_otari__otari_ai',
  is_configured: true,
  metadata: { display_name: 'Otari (otari.ai)', description: 'Custom provider' },
} as unknown as ProviderDetails;

function renderGrid(isOnboarding: boolean, providers = [anthropic]) {
  render(
    <ProviderGrid
      providers={providers}
      isOnboarding={isOnboarding}
      refreshProviders={vi.fn()}
      setView={vi.fn()}
    />,
    { wrapper: IntlTestWrapper }
  );
  return userEvent.setup();
}

describe('Otari in the provider grid', () => {
  it('offers Otari in Settings', () => {
    renderGrid(false);
    expect(screen.getByTestId('otari-settings-card')).toBeInTheDocument();
  });

  it('is found by searching for it', async () => {
    const user = renderGrid(false);
    await user.type(screen.getByPlaceholderText('Search providers...'), 'otari');
    expect(screen.getByTestId('otari-settings-card')).toBeInTheDocument();
    expect(screen.queryByText(/No providers match/)).not.toBeInTheDocument();
  });

  it('steps aside for other searches', async () => {
    const user = renderGrid(false);
    await user.type(screen.getByPlaceholderText('Search providers...'), 'anthropic');
    expect(screen.queryByTestId('otari-settings-card')).not.toBeInTheDocument();
  });

  it('leaves onboarding alone, which has its own Otari path', () => {
    renderGrid(true, [anthropic, savedOtari]);
    expect(screen.queryByTestId('otari-settings-card')).not.toBeInTheDocument();
    expect(screen.getByText('Otari (otari.ai)')).toBeInTheDocument();
  });

  it('shows a saved Otari once, on its own card', async () => {
    (window.electron as unknown as { otari: unknown }).otari = {
      keyInfo: vi.fn().mockResolvedValue({
        provider: 'custom_otari__otari_ai',
        revocable: true,
        manageable: false,
      }),
    };
    renderGrid(false, [anthropic, savedOtari]);
    expect(await screen.findByRole('button', { name: 'Disconnect' })).toBeInTheDocument();
    await waitFor(() => expect(screen.getAllByText('Otari (otari.ai)')).toHaveLength(1));
    expect(screen.getByText('Anthropic')).toBeInTheDocument();
  });

  it('never lists a saved Otari as a custom card while looking it up', () => {
    (window.electron as unknown as { otari: unknown }).otari = {
      keyInfo: vi.fn(() => new Promise(() => {})),
    };
    renderGrid(false, [anthropic, savedOtari]);
    expect(screen.getByText('Anthropic')).toBeInTheDocument();
    expect(screen.queryByText('Otari (otari.ai)')).not.toBeInTheDocument();
  });

  it('shows the saved Otari on its card when a search names it', async () => {
    (window.electron as unknown as { otari: unknown }).otari = {
      keyInfo: vi.fn().mockResolvedValue({
        provider: 'custom_otari__otari_ai',
        revocable: true,
        manageable: false,
      }),
    };
    const user = renderGrid(false, [anthropic, savedOtari]);
    expect(await screen.findByRole('button', { name: 'Disconnect' })).toBeInTheDocument();
    await user.type(screen.getByPlaceholderText('Search providers...'), 'otari (otari.ai)');
    expect(screen.getByTestId('otari-settings-card')).toBeInTheDocument();
    expect(screen.getAllByText('Otari (otari.ai)')).toHaveLength(1);
  });

  it('still lists a provider named Otari that Skink did not save', async () => {
    renderGrid(false, [anthropic, savedOtari]);
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Connect Otari' })).toBeInTheDocument()
    );
    expect(screen.getByText('Otari (otari.ai)')).toBeInTheDocument();
  });

  it('lists a provider named Otari when looking it up fails', async () => {
    (window.electron as unknown as { otari: unknown }).otari = {
      keyInfo: vi.fn().mockRejectedValue(new Error('no main process')),
    };
    vi.spyOn(console, 'error').mockImplementation(() => {});
    renderGrid(false, [anthropic, savedOtari]);
    expect(await screen.findByText('Otari (otari.ai)')).toBeInTheDocument();
  });

  it('keeps a disconnected Otari off the list until the list drops it', async () => {
    (window.electron as unknown as { otari: unknown }).otari = {
      keyInfo: vi.fn().mockResolvedValue({
        provider: 'custom_otari__otari_ai',
        revocable: true,
        manageable: false,
      }),
      disconnect: vi.fn().mockResolvedValue('revoked'),
    };
    const user = renderGrid(false, [anthropic, savedOtari]);
    await user.click(await screen.findByRole('button', { name: 'Disconnect' }));
    expect(await screen.findByRole('button', { name: 'Connect Otari' })).toBeInTheDocument();
    expect(screen.queryByText('Otari (otari.ai)')).not.toBeInTheDocument();
  });
});
