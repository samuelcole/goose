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
const features = vi.hoisted(() => ({ localInference: true, isLoading: false }));
vi.mock('../../contexts/FeaturesContext', () => ({ useFeatures: () => features }));
const localCheck = vi.hoisted(() => ({ checkLocalModels: vi.fn() }));
vi.mock('../../skink/localModels/localModelCheck', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../skink/localModels/localModelCheck')>()),
  ...localCheck,
}));
const otariProps = vi.hoisted(() => ({ last: null as unknown }));
vi.mock('../../skink/otari/OtariConnect', () => ({
  default: (props: unknown) => {
    otariProps.last = props;
    return <div data-testid="otari-connect" />;
  },
}));
const suggestedProps = vi.hoisted(() => ({ last: null as unknown }));
vi.mock('../../skink/localModels/SuggestedLocalModel', () => ({
  default: (props: unknown) => {
    suggestedProps.last = props;
    return <div data-testid="suggested-local-model" />;
  },
}));
const savedOtari = vi.hoisted(() => ({ saved: null as unknown }));
vi.mock('../../skink/otari/useSavedOtari', () => ({
  useSavedOtari: () => ({ saved: savedOtari.saved, listable: () => true, forget: () => {} }),
}));

import ProviderSelector from './ProviderSelector';
import { formatGB, SUGGESTED_LOCAL_MODELS } from '../../skink/localModels/catalog';
import type { LocalModelCheck } from '../../skink/localModels/localModelCheck';
import type { LocalModelResponse } from '../../acp/local-inference';

const MODEL = SUGGESTED_LOCAL_MODELS[0];
const SIZE = formatGB(MODEL.downloadBytes);
const NOTHING_HERE = { downloaded: null, activeDownloadId: null, ollamaModel: null };
const FITS: LocalModelCheck = { ...NOTHING_HERE, suggestion: { kind: 'suggest', model: MODEL } };
const TOO_SMALL: LocalModelCheck = { ...NOTHING_HERE, suggestion: { kind: 'too-small' } };
const LOW_DISK: LocalModelCheck = {
  ...NOTHING_HERE,
  suggestion: { kind: 'low-disk', model: MODEL, neededBytes: MODEL.downloadBytes * 3 },
};
const DOWNLOADED = {
  ...TOO_SMALL,
  downloaded: { id: MODEL.spec, status: { state: 'Downloaded' } } as unknown as LocalModelResponse,
};
const IN_OLLAMA: LocalModelCheck = { ...TOO_SMALL, ollamaModel: 'gemma4:e4b' };

const pressed = (name: RegExp) =>
  screen.getByRole('button', { name }).getAttribute('aria-pressed') === 'true';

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
  features.localInference = true;
  features.isLoading = false;
  localCheck.checkLocalModels.mockResolvedValue(FITS);
  suggestedProps.last = null;
  otariProps.last = null;
  savedOtari.saved = null;
});

describe('ProviderSelector', () => {
  it('offers three short, plain choices with no jargon', async () => {
    renderSelector();

    const online = screen.getByRole('button', { name: /Online/ });
    expect(online).toHaveTextContent('Ready in seconds.');
    expect(await screen.findByRole('button', { name: /On this computer/ })).toHaveTextContent(
      'Private.'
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

  it('says web searches go to Keenable when picking your own account, by default', async () => {
    const { user } = renderSelector();
    await user.click(screen.getByRole('button', { name: /Your account/ }));

    expect(
      await screen.findByText('Web searches go to Keenable, a search service.')
    ).toBeInTheDocument();
  });

  it('says web searches go to Otari when picking your own account, if Otari is already connected', async () => {
    savedOtari.saved = { provider: ANTHROPIC };
    const { user } = renderSelector();
    await user.click(screen.getByRole('button', { name: /Your account/ }));

    expect(await screen.findByText('Web searches go to Otari.')).toBeInTheDocument();
    expect(screen.queryByText(/go to Keenable/)).not.toBeInTheDocument();
  });

  it('passes whether Otari is connected to the local-model panel', async () => {
    savedOtari.saved = { provider: ANTHROPIC };
    const { user } = renderSelector();
    await user.click(screen.getByRole('button', { name: /On this computer/ }));

    await waitFor(() => expect(suggestedProps.last).toMatchObject({ otariConnected: true }));
  });

  describe('which card starts selected', () => {
    it('picks On this computer when a suggested model fits, and says why in one line', async () => {
      renderSelector();

      await waitFor(() => expect(pressed(/On this computer/)).toBe(true));
      expect(pressed(/^Online/)).toBe(false);
      expect(screen.getByText('Picked because this computer can run it.')).toBeInTheDocument();
      expect(screen.getByTestId('suggested-local-model')).toBeInTheDocument();
      expect(screen.queryByTestId('otari-connect')).not.toBeInTheDocument();
    });

    it('picks nothing on a computer too small for a local model, and turns that card off', async () => {
      localCheck.checkLocalModels.mockResolvedValue(TOO_SMALL);
      renderSelector();

      const local = screen.getByRole('button', { name: /On this computer/ });
      await waitFor(() => expect(local).toHaveTextContent('Private. Needs a bigger computer.'));
      expect(local).toBeDisabled();
      expect(screen.queryAllByRole('button', { pressed: true })).toHaveLength(0);
      expect(screen.queryByText(/^Picked/)).not.toBeInTheDocument();
      expect(screen.queryByTestId('otari-connect')).not.toBeInTheDocument();
    });

    it('picks nothing when there is not enough free disk, and leaves that card on', async () => {
      localCheck.checkLocalModels.mockResolvedValue(LOW_DISK);
      renderSelector();

      const local = screen.getByRole('button', { name: /On this computer/ });
      await waitFor(() => expect(local).toHaveTextContent(`${SIZE} download.`));
      expect(local).toBeEnabled();
      expect(screen.queryAllByRole('button', { pressed: true })).toHaveLength(0);
    });

    it('picks On this computer on a small computer that already has the model', async () => {
      for (const check of [DOWNLOADED, IN_OLLAMA]) {
        localCheck.checkLocalModels.mockResolvedValue(check);
        const { unmount } = render(<ProviderSelector onConfigured={vi.fn()} />, {
          wrapper: IntlTestWrapper,
        });
        await waitFor(() => expect(pressed(/On this computer/)).toBe(true));
        unmount();
      }
    });

    it('selects nothing, and connects or downloads nothing, until the check is done', async () => {
      localCheck.checkLocalModels.mockReturnValue(new Promise(() => {}));
      renderSelector();

      expect(pressed(/^Online/)).toBe(false);
      expect(pressed(/On this computer/)).toBe(false);
      expect(pressed(/Your account/)).toBe(false);
      expect(screen.queryByTestId('otari-connect')).not.toBeInTheDocument();
      expect(screen.queryByTestId('suggested-local-model')).not.toBeInTheDocument();
      expect(screen.queryByText(/^Picked/)).not.toBeInTheDocument();
    });

    it('waits for the app to say whether local models are available', async () => {
      features.isLoading = true;
      features.localInference = false;
      renderSelector();

      expect(pressed(/^Online/)).toBe(false);
      expect(screen.queryByTestId('otari-connect')).not.toBeInTheDocument();
      expect(localCheck.checkLocalModels).not.toHaveBeenCalled();
    });

    it('keeps a card the user picked while the check was still running', async () => {
      let finish: (check: LocalModelCheck) => void = () => {};
      localCheck.checkLocalModels.mockReturnValue(new Promise((resolve) => (finish = resolve)));
      const { user } = renderSelector();

      await user.click(screen.getByRole('button', { name: /Your account/ }));
      finish(FITS);

      await waitFor(() => expect(localCheck.checkLocalModels).toHaveBeenCalled());
      await screen.findByRole('button', { name: 'Sign in with ChatGPT' });
      expect(pressed(/Your account/)).toBe(true);
      expect(pressed(/On this computer/)).toBe(false);
      expect(screen.queryByText(/^Picked/)).not.toBeInTheDocument();
    });

    it('gives no reason for a card the user picked themselves, even when the check agrees', async () => {
      let finish: (check: LocalModelCheck) => void = () => {};
      localCheck.checkLocalModels.mockReturnValue(new Promise((resolve) => (finish = resolve)));
      const { user } = renderSelector();

      await user.click(screen.getByRole('button', { name: /On this computer/ }));
      finish(FITS);

      await screen.findByTestId('suggested-local-model');
      await waitFor(() =>
        expect(screen.getByRole('button', { name: /On this computer/ })).toHaveTextContent(
          `${SIZE} download.`
        )
      );
      expect(screen.queryByText(/^Picked/)).not.toBeInTheDocument();
    });

    it('drops the reason once the user picks another card', async () => {
      const { user } = renderSelector();
      await screen.findByText('Picked because this computer can run it.');

      await user.click(screen.getByRole('button', { name: /^Online/ }));
      expect(screen.queryByText(/^Picked/)).not.toBeInTheDocument();
    });

    it('picks nothing when the check fails, and leaves the local card on', async () => {
      localCheck.checkLocalModels.mockRejectedValue(new Error('no answer'));
      renderSelector();

      await waitFor(() => expect(localCheck.checkLocalModels).toHaveBeenCalled());
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(screen.queryAllByRole('button', { pressed: true })).toHaveLength(0);
      expect(screen.getByRole('button', { name: /On this computer/ })).toBeEnabled();
      expect(screen.queryByText(/^Picked/)).not.toBeInTheDocument();
    });

    it('picks nothing, and checks nothing, when local models are off', async () => {
      features.localInference = false;
      renderSelector();

      expect(screen.queryAllByRole('button', { pressed: true })).toHaveLength(0);
      expect(screen.queryByRole('button', { name: /On this computer/ })).not.toBeInTheDocument();
      expect(screen.queryByText(/^Picked/)).not.toBeInTheDocument();
      expect(localCheck.checkLocalModels).not.toHaveBeenCalled();
    });

    it('starts signing in to Online as soon as the user picks it', async () => {
      localCheck.checkLocalModels.mockResolvedValue(TOO_SMALL);
      const { user } = renderSelector();
      await screen.findByText('Private. Needs a bigger computer.');

      await user.click(screen.getByRole('button', { name: /^Online/ }));
      expect(pressed(/^Online/)).toBe(true);
      expect(otariProps.last).toMatchObject({ autoConnect: true });
    });

    it('hands its check to the local model panel so it does not check again', async () => {
      renderSelector();
      await screen.findByTestId('suggested-local-model');

      expect(suggestedProps.last).toMatchObject({ initialCheck: FITS });
    });
  });

  describe('what the cards say', () => {
    it('names who runs Online, on the card', () => {
      renderSelector();
      expect(screen.getByRole('button', { name: /^Online/ })).toHaveTextContent(
        'Run by Mozilla.ai. Ready in seconds.'
      );
    });

    it("shows the suggested model's download size on the On this computer card", async () => {
      renderSelector();
      const card = screen.getByRole('button', { name: /On this computer/ });
      await waitFor(() => expect(card).toHaveTextContent(`Private. ${SIZE} download.`));
    });

    it('says nothing about size when the model is already on this computer', async () => {
      for (const check of [DOWNLOADED, IN_OLLAMA]) {
        localCheck.checkLocalModels.mockResolvedValue(check);
        const { unmount } = render(<ProviderSelector onConfigured={vi.fn()} />, {
          wrapper: IntlTestWrapper,
        });
        const card = screen.getByRole('button', { name: /On this computer/ });
        await waitFor(() => expect(card).toHaveTextContent('Private. Already on this computer.'));
        expect(card).not.toHaveTextContent(/GB|download/i);
        unmount();
      }
    });

    it('lets go of On this computer when the user picked it before the check found it too small', async () => {
      let finish: (check: LocalModelCheck) => void = () => {};
      localCheck.checkLocalModels.mockReturnValue(new Promise((resolve) => (finish = resolve)));
      const { user } = renderSelector();
      const local = screen.getByRole('button', { name: /On this computer/ });
      await user.click(local);
      expect(local).toHaveAttribute('aria-pressed', 'true');

      finish(TOO_SMALL);
      await waitFor(() => expect(local).toBeDisabled());
      expect(local).toHaveAttribute('aria-pressed', 'false');
    });

    it('keeps the plain line until the check is done', () => {
      localCheck.checkLocalModels.mockReturnValue(new Promise(() => {}));
      renderSelector();
      expect(screen.getByRole('button', { name: /On this computer/ })).toHaveTextContent(
        'Private. One download.'
      );
    });
  });
});
