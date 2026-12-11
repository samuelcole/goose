import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { IntlTestWrapper } from '../../i18n/test-utils';
import type { ProviderDetails } from '../../types/providers';
import type { OtariIpcBridge } from './otariMain';

const acp = vi.hoisted(() => ({
  acpSaveDefaults: vi.fn(),
  acpGetCustomProvider: vi.fn(),
  acpDeleteCustomProvider: vi.fn(),
  acpReadDefaults: vi.fn(),
}));
vi.mock('../../acp/providers', () => acp);

const refreshCurrentModelAndProvider = vi.hoisted(() => vi.fn());
vi.mock('../../components/ModelAndProviderContext', () => ({
  useModelAndProvider: () => ({ refreshCurrentModelAndProvider }),
}));

vi.mock('./OtariConnect', () => ({
  default: ({ onConfigured }: { onConfigured: (p: string, m?: string) => Promise<void> }) => (
    <button onClick={() => void onConfigured('custom_otari__otari_ai', 'z-ai/glm-5.3')}>
      finish connecting
    </button>
  ),
}));

import OtariSettingsCard, {
  deleteProviderRevokingOtari,
  otariCardMatches,
} from './OtariSettingsCard';

const saved = {
  name: 'custom_otari__otari_ai',
  metadata: { display_name: 'Otari (otari.ai)' },
} as unknown as ProviderDetails;
const other = {
  name: 'anthropic',
  metadata: { display_name: 'Anthropic' },
} as unknown as ProviderDetails;
const ADDRESS = 'https://otari.ai/api/v1';

let otari: Partial<{ [K in keyof OtariIpcBridge]: ReturnType<typeof vi.fn> }>;

beforeEach(() => {
  vi.clearAllMocks();
  otari = {
    keyInfo: vi.fn().mockResolvedValue({
      provider: 'custom_otari__otari_ai',
      revocable: true,
      manageable: true,
    }),
    openManage: vi.fn().mockResolvedValue(true),
    disconnect: vi.fn().mockResolvedValue('revoked'),
  };
  (window.electron as unknown as { otari: typeof otari }).otari = otari;
  acp.acpReadDefaults.mockResolvedValue({ providerId: 'anthropic', modelId: 'claude' });
  acp.acpGetCustomProvider.mockResolvedValue({
    provider: { apiUrl: `${ADDRESS}/chat/completions` },
  });
});

function renderCard(providers: ProviderDetails[]) {
  const onChanged = vi.fn();
  render(<OtariSettingsCard providers={providers} onChanged={onChanged} />, {
    wrapper: IntlTestWrapper,
  });
  return { onChanged, user: userEvent.setup() };
}

describe('OtariSettingsCard', () => {
  it('matches a search for Otari, and an empty search', () => {
    expect(otariCardMatches('')).toBe(true);
    expect(otariCardMatches('ota')).toBe(true);
    expect(otariCardMatches('anthropic')).toBe(false);
  });

  it('opens the onboarding connect flow, and makes Otari the default', async () => {
    const { user, onChanged } = renderCard([other]);
    await user.click(screen.getByRole('button', { name: 'Connect Otari' }));
    await user.click(await screen.findByRole('button', { name: 'finish connecting' }));
    await waitFor(() =>
      expect(acp.acpSaveDefaults).toHaveBeenCalledWith('custom_otari__otari_ai', 'z-ai/glm-5.3')
    );
    expect(refreshCurrentModelAndProvider).toHaveBeenCalled();
    expect(onChanged).toHaveBeenCalled();
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'finish connecting' })).not.toBeInTheDocument()
    );
  });

  it('shows a connected Otari, with its key', async () => {
    const { user } = renderCard([other, saved]);
    expect(await screen.findByText('Otari (otari.ai)')).toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: 'Manage key' }));
    expect(otari.keyInfo).toHaveBeenCalledWith(ADDRESS);
    expect(otari.openManage).toHaveBeenCalledWith(ADDRESS);
  });

  it('hides Manage key when there is no page for it', async () => {
    otari.keyInfo!.mockResolvedValue({
      provider: 'custom_otari__otari_ai',
      revocable: false,
      manageable: false,
    });
    renderCard([saved]);
    await waitFor(() => expect(otari.keyInfo).toHaveBeenCalled());
    expect(screen.queryByRole('button', { name: 'Manage key' })).not.toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Disconnect' })).toBeInTheDocument();
  });

  it('connects again through the same flow', async () => {
    const { user } = renderCard([saved]);
    await user.click(await screen.findByRole('button', { name: 'Connect again' }));
    expect(await screen.findByRole('button', { name: 'finish connecting' })).toBeInTheDocument();
  });

  it('removes Otari, then revokes its key, on Disconnect', async () => {
    const { user, onChanged } = renderCard([saved]);
    await user.click(await screen.findByRole('button', { name: 'Disconnect' }));
    await waitFor(() => expect(otari.disconnect).toHaveBeenCalledWith(ADDRESS));
    expect(acp.acpDeleteCustomProvider).toHaveBeenCalledWith('custom_otari__otari_ai');
    expect(acp.acpDeleteCustomProvider.mock.invocationCallOrder[0]).toBeLessThan(
      otari.disconnect!.mock.invocationCallOrder[0]
    );
    expect(onChanged).toHaveBeenCalled();
    expect(await screen.findByRole('button', { name: 'Connect Otari' })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('removes Otari when it had no key of its own to revoke', async () => {
    otari.disconnect!.mockResolvedValue('none');
    const { user } = renderCard([saved]);
    await user.click(await screen.findByRole('button', { name: 'Disconnect' }));
    await waitFor(() => expect(acp.acpDeleteCustomProvider).toHaveBeenCalled());
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('says so when Otari was removed but its key could not be revoked', async () => {
    otari.disconnect!.mockResolvedValue('failed');
    const { user, onChanged } = renderCard([saved]);
    await user.click(await screen.findByRole('button', { name: 'Disconnect' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/key couldn't be revoked/);
    expect(acp.acpDeleteCustomProvider).toHaveBeenCalled();
    expect(onChanged).toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Connect Otari' })).toBeInTheDocument();
  });

  it('counts a revoke that throws as one that failed', async () => {
    otari.disconnect!.mockRejectedValue(new Error('IPC gone'));
    const { user } = renderCard([saved]);
    await user.click(await screen.findByRole('button', { name: 'Disconnect' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/key couldn't be revoked/);
  });

  it('says so, and revokes nothing, when goose fails to remove Otari', async () => {
    acp.acpDeleteCustomProvider.mockRejectedValueOnce(new Error('Cannot delete active provider'));
    const { user, onChanged } = renderCard([saved]);
    await user.click(await screen.findByRole('button', { name: 'Disconnect' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/Couldn't disconnect Otari/);
    expect(otari.disconnect).not.toHaveBeenCalled();
    expect(onChanged).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Disconnect' })).toBeInTheDocument();
  });

  it('says so when checking the provider in use fails', async () => {
    acp.acpReadDefaults.mockRejectedValueOnce(new Error('goose went away'));
    const { user } = renderCard([saved]);
    await user.click(await screen.findByRole('button', { name: 'Disconnect' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/Couldn't disconnect Otari/);
    expect(acp.acpDeleteCustomProvider).not.toHaveBeenCalled();
    expect(otari.disconnect).not.toHaveBeenCalled();
  });

  it('drops a message about a connection that has gone another way', async () => {
    acp.acpReadDefaults.mockResolvedValue({
      providerId: 'custom_otari__otari_ai',
      modelId: 'z-ai/glm-5.3',
    });
    const onChanged = vi.fn();
    const { rerender } = render(<OtariSettingsCard providers={[saved]} onChanged={onChanged} />, {
      wrapper: IntlTestWrapper,
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Disconnect' }));
    expect(await screen.findByText(/Choose another provider first/)).toBeInTheDocument();

    rerender(<OtariSettingsCard providers={[other]} onChanged={onChanged} />);
    expect(await screen.findByRole('button', { name: 'Connect Otari' })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('stays disconnected when an older look for the saved Otari finishes late', async () => {
    const onChanged = vi.fn();
    const { rerender } = render(<OtariSettingsCard providers={[saved]} onChanged={onChanged} />, {
      wrapper: IntlTestWrapper,
    });
    const user = userEvent.setup();
    const disconnectButton = await screen.findByRole('button', { name: 'Disconnect' });

    let finishLook: (info: unknown) => void = () => {};
    otari.keyInfo!.mockImplementationOnce(() => new Promise((resolve) => (finishLook = resolve)));
    rerender(<OtariSettingsCard providers={[saved, other]} onChanged={onChanged} />);
    await waitFor(() => expect(otari.keyInfo).toHaveBeenCalledTimes(2));

    await user.click(disconnectButton);
    expect(await screen.findByRole('button', { name: 'Connect Otari' })).toBeInTheDocument();

    finishLook({ provider: 'custom_otari__otari_ai', revocable: true, manageable: true });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.getByRole('button', { name: 'Connect Otari' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Disconnect' })).not.toBeInTheDocument();
  });

  it('tells the grid which provider it shows', async () => {
    const onConnectedChange = vi.fn();
    const { unmount } = render(
      <OtariSettingsCard
        providers={[saved]}
        onChanged={vi.fn()}
        onConnectedChange={onConnectedChange}
      />,
      { wrapper: IntlTestWrapper }
    );
    await waitFor(() =>
      expect(onConnectedChange).toHaveBeenLastCalledWith('custom_otari__otari_ai')
    );
    unmount();
    expect(onConnectedChange).toHaveBeenLastCalledWith(null);
  });

  it('asks for another provider first when Otari is the one in use, and revokes nothing', async () => {
    acp.acpReadDefaults.mockResolvedValue({
      providerId: 'custom_otari__otari_ai',
      modelId: 'z-ai/glm-5.3',
    });
    const { user, onChanged } = renderCard([saved]);
    await user.click(await screen.findByRole('button', { name: 'Disconnect' }));
    expect(await screen.findByText(/Choose another provider first/)).toBeInTheDocument();
    expect(otari.disconnect).not.toHaveBeenCalled();
    expect(acp.acpDeleteCustomProvider).not.toHaveBeenCalled();
    expect(onChanged).not.toHaveBeenCalled();
  });
});

describe('deleteProviderRevokingOtari', () => {
  it('revokes an Otari key only after goose has deleted the provider', async () => {
    await expect(deleteProviderRevokingOtari(saved)).resolves.toBe('revoked');
    expect(acp.acpDeleteCustomProvider).toHaveBeenCalledWith('custom_otari__otari_ai');
    expect(otari.disconnect).toHaveBeenCalledWith(ADDRESS);
    expect(acp.acpDeleteCustomProvider.mock.invocationCallOrder[0]).toBeLessThan(
      otari.disconnect!.mock.invocationCallOrder[0]
    );
  });

  it('revokes nothing when goose refuses to delete', async () => {
    acp.acpDeleteCustomProvider.mockRejectedValueOnce(new Error('Cannot delete active provider'));
    await expect(deleteProviderRevokingOtari(saved)).rejects.toThrow('active provider');
    expect(otari.disconnect).not.toHaveBeenCalled();
  });

  it('leaves other providers alone', async () => {
    await expect(deleteProviderRevokingOtari(other)).resolves.toBe('none');
    expect(acp.acpDeleteCustomProvider).toHaveBeenCalledWith('anthropic');
    expect(otari.disconnect).not.toHaveBeenCalled();
  });

  it('leaves a hand-made provider named Otari alone when it points elsewhere', async () => {
    acp.acpGetCustomProvider.mockResolvedValue({
      provider: { apiUrl: 'https://api.example.com/v1/chat/completions' },
    });
    await deleteProviderRevokingOtari({
      name: 'custom_otari',
      metadata: { display_name: 'Otari' },
    } as unknown as ProviderDetails);
    expect(otari.disconnect).not.toHaveBeenCalled();
  });
});

describe('a hand-made provider named Otari', () => {
  const handMade = {
    name: 'custom_my_otari',
    metadata: { display_name: 'Otari (otari.ai)' },
  } as unknown as ProviderDetails;

  it('is not shown as the connected Otari, so it has no Disconnect', async () => {
    acp.acpGetCustomProvider.mockResolvedValue({
      provider: { apiUrl: 'https://proxy.example.com/v1/chat/completions' },
    });
    renderCard([handMade]);
    await waitFor(() => expect(acp.acpGetCustomProvider).toHaveBeenCalled());
    expect(screen.getByRole('button', { name: 'Connect Otari' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Disconnect' })).not.toBeInTheDocument();
  });

  it("is not Skink's Otari, even when it looks exactly like one, unless Skink saved it", async () => {
    otari.keyInfo!.mockResolvedValue({ provider: null, revocable: false, manageable: false });
    acp.acpGetCustomProvider.mockResolvedValue({
      provider: { apiUrl: 'http://localhost:1234/v1/chat/completions' },
    });
    renderCard([
      { name: 'custom_otari', metadata: { display_name: 'Otari' } } as unknown as ProviderDetails,
    ]);
    await waitFor(() => expect(otari.keyInfo).toHaveBeenCalled());
    expect(screen.getByRole('button', { name: 'Connect Otari' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Disconnect' })).not.toBeInTheDocument();
  });

  it('revokes nothing when deleting a look-alike Skink never saved', async () => {
    otari.keyInfo!.mockResolvedValue({
      provider: 'custom_otari__otari_ai',
      revocable: true,
      manageable: false,
    });
    await deleteProviderRevokingOtari({
      name: 'custom_otari__otari_ai_2',
      metadata: { display_name: 'Otari (otari.ai)' },
    } as unknown as ProviderDetails);
    expect(acp.acpDeleteCustomProvider).toHaveBeenCalledWith('custom_otari__otari_ai_2');
    expect(otari.disconnect).not.toHaveBeenCalled();
  });
});
