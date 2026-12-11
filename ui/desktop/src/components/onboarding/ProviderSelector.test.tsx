import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { IntlTestWrapper } from '../../i18n/test-utils';
import type { ProviderDetails } from '../../types/providers';

const acp = vi.hoisted(() => ({
  acpListSetupProviderDetails: vi.fn(),
  acpListCatalogProviderDetails: vi.fn(),
  acpGetProviderDetails: vi.fn(),
  acpCreateCustomProviderFromRequest: vi.fn(),
  acpAuthenticateProvider: vi.fn(),
}));
vi.mock('../../acp/providers', () => acp);
vi.mock('../../contexts/FeaturesContext', () => ({
  useFeatures: () => ({ localInference: true }),
}));
vi.mock('../../skink/otari/OtariConnect', () => ({
  default: () => <div data-testid="otari-connect" />,
}));
vi.mock('../../skink/localModels/SuggestedLocalModel', () => ({
  default: () => <div data-testid="suggested-local-model" />,
}));

import ProviderSelector from './ProviderSelector';

function provider(name: string, displayName: string, oauth = false): ProviderDetails {
  return {
    name,
    is_configured: false,
    provider_type: 'Preferred',
    metadata: {
      name,
      display_name: displayName,
      description: `${displayName} description`,
      default_model: 'm',
      known_models: [],
      model_doc_link: '',
      config_keys: oauth ? [{ name: 'TOKEN', required: true, secret: true, oauth_flow: true }] : [],
    },
  } as unknown as ProviderDetails;
}

const CHATGPT = provider('chatgpt_codex', 'ChatGPT Codex', true);
const ANTHROPIC = provider('anthropic', 'Anthropic');

function renderSelector() {
  const onConfigured = vi.fn();
  render(<ProviderSelector onConfigured={onConfigured} />, { wrapper: IntlTestWrapper });
  return { onConfigured, user: userEvent.setup() };
}

beforeEach(() => {
  vi.clearAllMocks();
  acp.acpListSetupProviderDetails.mockResolvedValue([ANTHROPIC, CHATGPT]);
  acp.acpListCatalogProviderDetails.mockResolvedValue([]);
  acp.acpAuthenticateProvider.mockResolvedValue(undefined);
});

describe('ProviderSelector', () => {
  it('offers three short, plain choices with no jargon', () => {
    renderSelector();

    const online = screen.getByRole('button', { name: /Online/ });
    expect(online).toHaveTextContent('Ready in seconds.');
    expect(screen.getByRole('button', { name: /On this computer/ })).toHaveTextContent(
      'Private. One download.'
    );
    expect(screen.getByRole('button', { name: /Your account/ })).toHaveTextContent(
      'ChatGPT and others.'
    );
    expect(online).toHaveClass('cursor-pointer');
    expect(screen.queryByText(/Otari|gateway|API key/)).not.toBeInTheDocument();
  });

  it('puts signing in with ChatGPT first, and everything else behind More options', async () => {
    const { user, onConfigured } = renderSelector();
    await user.click(screen.getByRole('button', { name: /Your account/ }));

    const signIn = await screen.findByRole('button', { name: 'Sign in with ChatGPT' });
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    expect(screen.queryByText('Anthropic')).not.toBeInTheDocument();

    const more = screen.getByRole('button', { name: 'More options' });
    expect(more).toHaveAttribute('aria-expanded', 'false');
    expect(more).toHaveClass('cursor-pointer');
    await user.click(more);
    const section = screen.getByRole('group', { name: 'More options' });
    expect(within(section).getByRole('combobox')).toBeInTheDocument();

    await user.click(signIn);
    expect(acp.acpAuthenticateProvider).toHaveBeenCalledWith('chatgpt_codex');
    await waitFor(() => expect(onConfigured).toHaveBeenCalledWith('chatgpt_codex'));
  });

  it('says so when signing in with ChatGPT fails', async () => {
    acp.acpAuthenticateProvider.mockRejectedValueOnce(new Error('closed'));
    const { user, onConfigured } = renderSelector();
    await user.click(screen.getByRole('button', { name: /Your account/ }));
    await user.click(await screen.findByRole('button', { name: 'Sign in with ChatGPT' }));

    expect(await screen.findByRole('alert')).toHaveTextContent("Signing in didn't work");
    expect(onConfigured).not.toHaveBeenCalled();
  });

  it('opens More options when ChatGPT sign-in is not available', async () => {
    acp.acpListSetupProviderDetails.mockResolvedValue([ANTHROPIC]);
    const { user } = renderSelector();
    await user.click(screen.getByRole('button', { name: /Your account/ }));

    expect(await screen.findByRole('combobox')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Sign in with ChatGPT' })).not.toBeInTheDocument();
  });
});
