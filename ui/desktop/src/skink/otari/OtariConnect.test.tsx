import { StrictMode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { IntlTestWrapper } from '../../i18n/test-utils';
import type { OtariIpcBridge } from './otariMain';

const acp = vi.hoisted(() => ({
  acpCreateCustomProviderFromRequest: vi.fn(),
  acpUpdateCustomProviderFromRequest: vi.fn(),
  acpListProviderDetails: vi.fn(),
  acpGetCustomProvider: vi.fn(),
}));
vi.mock('../../acp/providers', () => acp);

import OtariConnect from './OtariConnect';

const LOCAL = {
  status: 'found',
  origin: 'http://localhost:8000',
  prefix: '/api/v1',
  operator: { kind: 'local' },
  signIn: true,
} as const;

const HOSTED = {
  status: 'found',
  origin: 'https://otari.ai',
  prefix: '/api/v1',
  operator: { kind: 'remote', host: 'otari.ai' },
  signIn: true,
} as const;

const NOTHING_LOCAL = {
  status: 'unreachable',
  origin: 'http://localhost:8000',
  operator: { kind: 'local' },
} as const;

let otari: { [K in keyof OtariIpcBridge]: ReturnType<typeof vi.fn> };

beforeEach(() => {
  vi.clearAllMocks();
  otari = {
    check: vi.fn().mockResolvedValue(LOCAL),
    connect: vi.fn().mockResolvedValue({ ok: true, key: 'otari-key' }),
    cancelConnect: vi.fn().mockResolvedValue(undefined),
    listModels: vi.fn().mockResolvedValue({ ok: true, models: ['ollama:qwen3', 'ollama:gemma'] }),
    probeTools: vi.fn().mockResolvedValue('supported'),
    saved: vi.fn().mockResolvedValue(undefined),
    keyInfo: vi.fn(),
    openManage: vi.fn(),
    disconnect: vi.fn(),
  };
  (window.electron as unknown as { otari: typeof otari }).otari = otari;
  acp.acpListProviderDetails.mockResolvedValue([]);
  acp.acpCreateCustomProviderFromRequest.mockResolvedValue({ provider_name: 'custom_otari' });
});

function renderConnect() {
  const onConfigured = vi.fn();
  render(<OtariConnect onConfigured={onConfigured} />, { wrapper: IntlTestWrapper });
  return { onConfigured, user: userEvent.setup() };
}

async function chooseModel(user: ReturnType<typeof userEvent.setup>, model: string) {
  await user.selectOptions(await screen.findByLabelText('Model'), model);
  await user.click(screen.getByRole('button', { name: 'Use this model' }));
}

describe('OtariConnect', () => {
  it('finds Otari on this computer without being asked', async () => {
    renderConnect();
    expect(await screen.findByText('Your chats stay on this computer.')).toBeInTheDocument();
    expect(otari.check).toHaveBeenCalledWith('http://localhost:8000', 'skink');
    expect(otari.check).toHaveBeenCalledTimes(1);
  });

  it('opens on otari.ai when nothing runs on this computer, without mentioning Docker', async () => {
    otari.check.mockImplementation(async (address: string) =>
      address === 'http://localhost:8000' ? NOTHING_LOCAL : HOSTED
    );
    const { user } = renderConnect();
    expect(await screen.findByText('Your chats go to otari.ai.')).toBeInTheDocument();
    expect(otari.check).toHaveBeenLastCalledWith('https://otari.ai', 'skink');
    expect(screen.queryByText(/docker/i)).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Connect' }));
    expect(otari.connect).toHaveBeenCalledWith('https://otari.ai/api/v1', 'skink');
  });

  it('opens on otari.ai when something else answers on this computer', async () => {
    otari.check.mockImplementation(async (address: string) =>
      address === 'http://localhost:8000'
        ? { status: 'not-otari', origin: 'http://localhost:8000', operator: { kind: 'local' } }
        : HOSTED
    );
    renderConnect();
    expect(await screen.findByText('Your chats go to otari.ai.')).toBeInTheDocument();
  });

  it('checks otari.ai again when it could not be reached', async () => {
    otari.check
      .mockResolvedValueOnce(NOTHING_LOCAL)
      .mockResolvedValueOnce({
        status: 'unreachable',
        origin: 'https://otari.ai',
        operator: { kind: 'remote', host: 'otari.ai' },
      })
      .mockResolvedValueOnce(HOSTED);
    const { user } = renderConnect();
    expect(await screen.findByText(/Can't reach Otari at https:\/\/otari\.ai/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Check again' }));
    expect(await screen.findByText('Your chats go to otari.ai.')).toBeInTheDocument();
    expect(otari.check).toHaveBeenLastCalledWith('https://otari.ai', 'skink');
  });

  it('keeps the API key, server address and client ID in one More options section, closed until asked', async () => {
    const { user } = renderConnect();
    await screen.findByText('Your chats stay on this computer.');
    expect(
      screen.queryByRole('button', { name: 'Use an API key instead' })
    ).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Advanced' })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('API key')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Server address')).not.toBeInTheDocument();
    const more = screen.getByRole('button', { name: 'More options' });
    expect(more).toHaveAttribute('aria-expanded', 'false');
    expect(more).toHaveClass('cursor-pointer');

    await user.click(more);
    expect(more).toHaveAttribute('aria-expanded', 'true');
    const section = screen.getByRole('group', { name: 'More options' });
    expect(within(section).getByLabelText('API key')).toBeInTheDocument();
    expect(within(section).getByLabelText('Server address')).toBeInTheDocument();
    expect(within(section).getByLabelText('Client ID')).toBeInTheDocument();

    await user.click(more);
    expect(screen.queryByLabelText('Server address')).not.toBeInTheDocument();
  });

  it('says how to start a local Otari when the user asks for one that is not running', async () => {
    otari.check.mockImplementation(async (address: string) =>
      address === 'http://localhost:8000' ? NOTHING_LOCAL : HOSTED
    );
    const { user } = renderConnect();
    await screen.findByText('Your chats go to otari.ai.');
    await user.click(screen.getByRole('button', { name: 'More options' }));
    const address = screen.getByLabelText('Server address');
    await user.clear(address);
    await user.type(address, 'http://localhost:8000');
    await user.click(screen.getByRole('button', { name: 'Check' }));
    expect(await screen.findByText(/docker compose up -d otari/)).toBeInTheDocument();
  });

  it('connects, checks the model can use tools, and saves Otari as the provider', async () => {
    const { user, onConfigured } = renderConnect();
    await user.click(await screen.findByRole('button', { name: 'Connect' }));
    expect(otari.connect).toHaveBeenCalledWith('http://localhost:8000/api/v1', 'skink');

    expect(screen.queryByLabelText('Model')).not.toBeInTheDocument();
    await waitFor(() => expect(otari.probeTools).toHaveBeenCalled());
    expect(otari.probeTools).toHaveBeenCalledWith(
      'http://localhost:8000/api/v1',
      'otari-key',
      'ollama:qwen3'
    );
    await waitFor(() => expect(onConfigured).toHaveBeenCalledWith('custom_otari', 'ollama:qwen3'));
    expect(acp.acpCreateCustomProviderFromRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        display_name: 'Otari',
        engine: 'openai',
        api_url: 'http://localhost:8000/api/v1/chat/completions',
        api_key: 'otari-key',
        requires_auth: true,
        models: ['ollama:qwen3', 'ollama:gemma'],
      })
    );
  });

  it('picks the preferred model the key can use, without asking', async () => {
    otari.listModels.mockResolvedValueOnce({
      ok: true,
      models: ['alibaba/qwen3-14b', 'deepseek/deepseek-v4.1-flash', 'z-ai/glm-5.3'],
    });
    const { user, onConfigured } = renderConnect();
    await user.click(await screen.findByRole('button', { name: 'Connect' }));
    await waitFor(() => expect(onConfigured).toHaveBeenCalledWith('custom_otari', 'z-ai/glm-5.3'));
    expect(otari.probeTools).toHaveBeenCalledTimes(1);
  });

  it('asks for a model only when the one it picked cannot use tools', async () => {
    otari.probeTools.mockResolvedValueOnce('unsupported');
    const { user, onConfigured } = renderConnect();
    await user.click(await screen.findByRole('button', { name: 'Connect' }));
    expect(await screen.findByText(/ollama:qwen3 can't use tools/)).toBeInTheDocument();
    expect(acp.acpCreateCustomProviderFromRequest).not.toHaveBeenCalled();
    expect(onConfigured).not.toHaveBeenCalled();

    await chooseModel(user, 'ollama:gemma');
    await waitFor(() => expect(onConfigured).toHaveBeenCalledWith('custom_otari', 'ollama:gemma'));
  });

  it('falls back to a pasted key when signing in fails', async () => {
    otari.connect.mockResolvedValueOnce({ ok: false, reason: 'token' });
    const { user, onConfigured } = renderConnect();
    await user.click(await screen.findByRole('button', { name: 'Connect' }));
    expect(await screen.findByText(/Signing in to Otari didn't work/)).toBeInTheDocument();

    await user.type(screen.getByLabelText('API key'), 'sk-pasted');
    await user.click(screen.getByRole('button', { name: 'Use key' }));
    expect(otari.listModels).toHaveBeenCalledWith('http://localhost:8000/api/v1', 'sk-pasted');
    await waitFor(() => expect(onConfigured).toHaveBeenCalled());
    expect(acp.acpCreateCustomProviderFromRequest).toHaveBeenCalledWith(
      expect.objectContaining({ api_key: 'sk-pasted' })
    );
  });

  it('goes straight to a pasted key when the server has no app sign-in', async () => {
    otari.check.mockResolvedValueOnce({ ...LOCAL, signIn: false });
    const { user, onConfigured } = renderConnect();
    expect(
      await screen.findByText(/This Otari doesn't offer sign-in for apps/)
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Connect' })).not.toBeInTheDocument();

    await user.type(screen.getByLabelText('API key'), 'sk-team');
    await user.click(screen.getByRole('button', { name: 'Use key' }));
    await waitFor(() => expect(onConfigured).toHaveBeenCalledWith('custom_otari', 'ollama:qwen3'));
    expect(otari.connect).not.toHaveBeenCalled();
  });

  it('asks to reconnect when Otari refuses the key', async () => {
    otari.listModels.mockResolvedValueOnce({ ok: false, reason: 'unauthorized' });
    const { user } = renderConnect();
    await user.click(await screen.findByRole('button', { name: 'Connect' }));
    expect(await screen.findByText(/Otari didn't accept that key/)).toBeInTheDocument();
  });

  it('names who runs a remote server, and keeps it apart from a local one', async () => {
    otari.check.mockImplementation(async (address: string) =>
      address === 'http://localhost:8000'
        ? LOCAL
        : {
            status: 'found',
            origin: 'https://otari.example.org',
            prefix: '/v1',
            operator: { kind: 'remote', host: 'otari.example.org' },
            signIn: true,
          }
    );
    acp.acpCreateCustomProviderFromRequest.mockResolvedValue({
      provider_name: 'custom_otari__otari_example_org_',
    });
    const { user, onConfigured } = renderConnect();
    await screen.findByText('Your chats stay on this computer.');

    await user.click(screen.getByRole('button', { name: 'More options' }));
    const address = screen.getByLabelText('Server address');
    await user.clear(address);
    await user.type(address, 'https://otari.example.org/v1');
    await user.click(screen.getByRole('button', { name: 'Check' }));
    expect(await screen.findByText('Your chats go to otari.example.org.')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Connect' }));
    expect(otari.connect).toHaveBeenCalledWith('https://otari.example.org/v1', 'skink');
    await waitFor(() => expect(onConfigured).toHaveBeenCalled());
    expect(acp.acpCreateCustomProviderFromRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        display_name: 'Otari (otari.example.org)',
        api_url: 'https://otari.example.org/v1/chat/completions',
      })
    );
  });

  it('sends the client ID set under a different server', async () => {
    const { user } = renderConnect();
    await screen.findByText('Your chats stay on this computer.');
    await user.click(screen.getByRole('button', { name: 'More options' }));
    const clientId = screen.getByLabelText('Client ID');
    await user.clear(clientId);
    await user.type(clientId, 'my-skink');
    await user.click(screen.getByRole('button', { name: 'Connect' }));
    expect(otari.connect).toHaveBeenCalledWith('http://localhost:8000/api/v1', 'my-skink');
  });

  it('leaves alone a provider that only shares the name', async () => {
    acp.acpListProviderDetails.mockResolvedValue([
      { name: 'custom_otari', metadata: { display_name: 'Otari' } },
    ]);
    acp.acpGetCustomProvider.mockResolvedValue({
      provider: { apiUrl: 'https://llm.example.net/v1/chat/completions' },
    });
    acp.acpCreateCustomProviderFromRequest.mockResolvedValue({ provider_name: 'custom_otari_1' });
    const { user, onConfigured } = renderConnect();
    await user.click(await screen.findByRole('button', { name: 'Connect' }));
    await waitFor(() =>
      expect(onConfigured).toHaveBeenCalledWith('custom_otari_1', 'ollama:qwen3')
    );
    expect(acp.acpUpdateCustomProviderFromRequest).not.toHaveBeenCalled();
  });

  it('updates the Otari provider it saved before instead of adding another', async () => {
    acp.acpListProviderDetails.mockResolvedValue([
      { name: 'custom_otari', metadata: { display_name: 'Otari' } },
    ]);
    acp.acpGetCustomProvider.mockResolvedValue({
      provider: { apiUrl: 'http://localhost:8000/api/v1/chat/completions' },
    });
    const { user, onConfigured } = renderConnect();
    await user.click(await screen.findByRole('button', { name: 'Connect' }));
    await waitFor(() => expect(onConfigured).toHaveBeenCalledWith('custom_otari', 'ollama:qwen3'));
    expect(acp.acpCreateCustomProviderFromRequest).not.toHaveBeenCalled();
    expect(acp.acpUpdateCustomProviderFromRequest).toHaveBeenCalledWith(
      'custom_otari',
      expect.objectContaining({ api_key: 'otari-key' })
    );
  });

  it('tells the main process which key it saved, before handing over', async () => {
    const { user, onConfigured } = renderConnect();
    await user.click(await screen.findByRole('button', { name: 'Connect' }));
    await waitFor(() => expect(onConfigured).toHaveBeenCalled());
    expect(otari.saved).toHaveBeenCalledWith(
      'http://localhost:8000/api/v1',
      'otari-key',
      'custom_otari'
    );
    expect(otari.saved.mock.invocationCallOrder[0]).toBeLessThan(
      onConfigured.mock.invocationCallOrder[0]
    );
  });

  it('says nothing was saved when saving the provider fails', async () => {
    acp.acpCreateCustomProviderFromRequest.mockRejectedValue(new Error('nope'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { user } = renderConnect();
    await user.click(await screen.findByRole('button', { name: 'Connect' }));
    expect(await screen.findByText(/Couldn't save Otari/)).toBeInTheDocument();
    expect(otari.saved).not.toHaveBeenCalled();
  });

  describe('starting sign-in as soon as Online is chosen', () => {
    function renderAutoConnect() {
      const onConfigured = vi.fn();
      render(
        <StrictMode>
          <OtariConnect onConfigured={onConfigured} autoConnect />
        </StrictMode>,
        { wrapper: IntlTestWrapper }
      );
      return { onConfigured, user: userEvent.setup() };
    }

    it('opens sign-in once, without a click, and shows only the wait and Cancel', async () => {
      otari.connect.mockReturnValue(new Promise(() => {}));
      renderAutoConnect();

      expect(await screen.findByText('Finish signing in to Otari in your browser.')).toBeVisible();
      expect(otari.connect).toHaveBeenCalledTimes(1);
      expect(otari.connect).toHaveBeenCalledWith('http://localhost:8000/api/v1', 'skink');
      expect(screen.getByRole('button', { name: 'Cancel' })).toBeVisible();
      expect(screen.queryByRole('button', { name: 'Connect' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'More options' })).not.toBeInTheDocument();
    });

    it('cancels the sign-in when the user picks another card while it waits', async () => {
      otari.connect.mockReturnValue(new Promise(() => {}));
      const { unmount } = render(<OtariConnect onConfigured={vi.fn()} autoConnect />, {
        wrapper: IntlTestWrapper,
      });
      await screen.findByText('Finish signing in to Otari in your browser.');
      expect(otari.cancelConnect).not.toHaveBeenCalled();
      unmount();
      expect(otari.cancelConnect).toHaveBeenCalledTimes(1);
    });

    it('offers Connect and More options after the user cancels, without starting again', async () => {
      otari.connect.mockResolvedValue({ ok: false, reason: 'cancelled' });
      renderAutoConnect();

      // Connect also shows for a moment once the server is found, before the
      // sign-in starts, so wait for the sign-in before looking for it again.
      await waitFor(() => expect(otari.connect).toHaveBeenCalled());
      expect(await screen.findByRole('button', { name: 'Connect' })).toBeVisible();
      expect(screen.getByRole('button', { name: 'More options' })).toBeVisible();
      expect(otari.connect).toHaveBeenCalledTimes(1);
    });

    it('carries on to save Otari when sign-in succeeds', async () => {
      const { onConfigured } = renderAutoConnect();
      await waitFor(() =>
        expect(onConfigured).toHaveBeenCalledWith('custom_otari', 'ollama:qwen3')
      );
    });

    it('waits for a key instead when the server has no app sign-in', async () => {
      otari.check.mockResolvedValue({ ...LOCAL, signIn: false });
      renderAutoConnect();

      expect(await screen.findByLabelText('API key')).toBeVisible();
      expect(otari.connect).not.toHaveBeenCalled();
    });

    it('does not start sign-in on its own unless asked to', async () => {
      renderConnect();
      expect(await screen.findByRole('button', { name: 'Connect' })).toBeVisible();
      expect(otari.connect).not.toHaveBeenCalled();
    });
  });
});
