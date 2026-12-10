// Otari's card in the upstream provider grid (components/settings/providers).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { IntlTestWrapper } from '../../i18n/test-utils';
import type { ProviderDetails } from '../../types/providers';

vi.mock('../../acp/providers', () => ({
  acpCreateCustomProviderFromRequest: vi.fn(),
  acpGetCustomProvider: vi.fn(),
  acpDeleteCustomProvider: vi.fn(),
  acpUpdateCustomProviderFromRequest: vi.fn(),
  acpSaveDefaults: vi.fn(),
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

function renderGrid(isOnboarding: boolean) {
  render(
    <ProviderGrid
      providers={[anthropic]}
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
    renderGrid(true);
    expect(screen.queryByTestId('otari-settings-card')).not.toBeInTheDocument();
  });
});
