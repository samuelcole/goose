import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import MemoryCard from './MemoryCard';
import { IntlTestWrapper } from '../../../i18n/test-utils';
import type { MemoryBridge, MemorySettings, MemoryState } from '../../../skink/memory/types';

function installBridge(
  state: MemoryState,
  settings: MemorySettings = { backend: 'off', mode: 'turn' }
) {
  const bridge: Partial<MemoryBridge> = {
    getState: vi.fn().mockResolvedValue(state),
    getSettings: vi.fn().mockResolvedValue(settings),
    retryInstall: vi.fn().mockResolvedValue(undefined),
  };
  (window as unknown as { electron: { memory?: Partial<MemoryBridge> } }).electron.memory = bridge;
  return bridge as MemoryBridge;
}

const renderCard = () => render(<MemoryCard />, { wrapper: IntlTestWrapper });

describe('MemoryCard', () => {
  beforeEach(() => {
    vi.spyOn(window.electron, 'setSetting').mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
    delete (window as unknown as { electron: { memory?: unknown } }).electron.memory;
    vi.restoreAllMocks();
  });

  it('shows the switch off and no status when memory is off', async () => {
    installBridge({ enabled: false, server: 'idle', install: null });
    renderCard();

    const switchEl = await screen.findByRole('switch');
    expect(switchEl).not.toBeChecked();
    expect(screen.queryByTestId('memory-status')).not.toBeInTheDocument();
  });

  it('turning the switch on writes milamem while keeping the mode', async () => {
    installBridge(
      { enabled: false, server: 'idle', install: null },
      { backend: 'off', mode: 'tools' }
    );
    renderCard();

    const switchEl = await screen.findByRole('switch');
    await userEvent.setup().click(switchEl);

    await waitFor(() =>
      expect(window.electron.setSetting).toHaveBeenCalledWith('skinkMemory', {
        backend: 'milamem',
        mode: 'tools',
      })
    );
  });

  it('turning the switch off writes off while keeping the mode', async () => {
    installBridge(
      { enabled: true, server: 'ready', install: null },
      { backend: 'milamem', mode: 'both' }
    );
    renderCard();

    const switchEl = await screen.findByRole('switch');
    await waitFor(() => expect(switchEl).toBeChecked());
    await userEvent.setup().click(switchEl);

    await waitFor(() =>
      expect(window.electron.setSetting).toHaveBeenCalledWith('skinkMemory', {
        backend: 'off',
        mode: 'both',
      })
    );
  });

  it('shows the installing step while a packaged install is running', async () => {
    installBridge({
      enabled: true,
      server: 'connecting',
      install: { state: 'installing', step: 'packages' },
    });
    renderCard();

    expect(await screen.findByText(/Downloading memory/)).toBeVisible();
    expect(screen.getByText('Step 2 of 3: Downloading packages')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
  });

  it('shows step 1 when the install has not started yet', async () => {
    installBridge({ enabled: true, server: 'idle', install: { state: 'not-installed' } });
    renderCard();

    expect(await screen.findByText('Step 1 of 3: Getting Python')).toBeVisible();
  });

  it('shows a plain failure message with a Retry button that retries the install', async () => {
    const bridge = installBridge({
      enabled: true,
      server: 'idle',
      install: { state: 'failed' },
    });
    renderCard();

    const retry = await screen.findByRole('button', { name: 'Retry' });
    expect(
      screen.getByText(
        "Memory couldn't be downloaded. Check your internet connection and try again."
      )
    ).toBeVisible();

    await userEvent.setup().click(retry);
    expect(bridge.retryInstall).toHaveBeenCalledTimes(1);
  });

  it('shows "Starting memory…" once installed but the server is not ready yet', async () => {
    installBridge({ enabled: true, server: 'connecting', install: { state: 'installed' } });
    renderCard();

    expect(await screen.findByText('Starting memory…')).toBeVisible();
  });

  it('shows "Memory is on." when the server is ready', async () => {
    installBridge({ enabled: true, server: 'ready', install: null });
    renderCard();

    expect(await screen.findByText('Memory is on.')).toBeVisible();
  });

  it('shows a restart message when the server is unavailable', async () => {
    installBridge({ enabled: true, server: 'unavailable', install: null });
    renderCard();

    expect(
      await screen.findByText("Memory couldn't start. Restart Skink to try again.")
    ).toBeVisible();
  });

  it('stops polling once unmounted', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const bridge = installBridge({ enabled: true, server: 'ready', install: null });
    const { unmount } = renderCard();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    const callsBeforeUnmount = (bridge.getState as ReturnType<typeof vi.fn>).mock.calls.length;
    expect(callsBeforeUnmount).toBeGreaterThan(1);

    unmount();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect((bridge.getState as ReturnType<typeof vi.fn>).mock.calls.length).toBe(
      callsBeforeUnmount
    );
  });
});
