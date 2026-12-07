import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import MemoryQuestion from './MemoryQuestion';
import { IntlTestWrapper } from '../../i18n/test-utils';
import type { MemoryBridge, MemorySettings, MemoryState } from '../../skink/memory/types';

function installBridge(
  state: MemoryState,
  settings: MemorySettings = { backend: 'off', mode: 'turn' }
) {
  const bridge: Partial<MemoryBridge> = {
    getState: vi.fn().mockResolvedValue(state),
    getSettings: vi.fn().mockResolvedValue(settings),
  };
  (window as unknown as { electron: { memory?: Partial<MemoryBridge> } }).electron.memory = bridge;
  return bridge as MemoryBridge;
}

const renderQuestion = () => render(<MemoryQuestion />, { wrapper: IntlTestWrapper });

describe('MemoryQuestion', () => {
  beforeEach(() => {
    vi.spyOn(window.electron, 'setSetting').mockResolvedValue(undefined);
  });

  afterEach(() => {
    delete (window as unknown as { electron: { memory?: unknown } }).electron.memory;
    vi.restoreAllMocks();
  });

  it('renders nothing when there is nothing to install (running from the repo)', async () => {
    installBridge({ enabled: true, server: 'ready', install: null });
    renderQuestion();

    await waitFor(() =>
      expect(screen.queryByTestId('onboarding-memory')).not.toBeInTheDocument()
    );
  });

  it('renders nothing before the first state arrives', () => {
    (window as unknown as { electron: { memory?: unknown } }).electron.memory = {
      getState: vi.fn(() => new Promise(() => {})),
      getSettings: vi.fn(() => new Promise(() => {})),
    };
    renderQuestion();

    expect(screen.queryByTestId('onboarding-memory')).not.toBeInTheDocument();
  });

  it('asks the question in a packaged app, defaulting to Not now', async () => {
    installBridge({ enabled: false, server: 'disabled', install: { state: 'not-installed' } });
    renderQuestion();

    const fieldset = await screen.findByTestId('onboarding-memory');
    expect(fieldset).toBeVisible();
    const notNow = screen.getByRole('radio', { name: 'Not now' });
    const yes = screen.getByRole('radio', { name: /Yes, remember/ });
    expect(notNow).toBeChecked();
    expect(yes).not.toBeChecked();
    expect(window.electron.setSetting).not.toHaveBeenCalled();
  });

  it('writes milamem when Yes is chosen, and off when switching back to Not now', async () => {
    installBridge(
      { enabled: false, server: 'disabled', install: { state: 'not-installed' } },
      { backend: 'off', mode: 'turn' }
    );
    renderQuestion();

    const yes = await screen.findByRole('radio', { name: /Yes, remember/ });
    const notNow = screen.getByRole('radio', { name: 'Not now' });
    const user = userEvent.setup();

    await user.click(yes);
    await waitFor(() =>
      expect(window.electron.setSetting).toHaveBeenCalledWith('skinkMemory', {
        backend: 'milamem',
        mode: 'turn',
      })
    );

    await user.click(notNow);
    await waitFor(() =>
      expect(window.electron.setSetting).toHaveBeenCalledWith('skinkMemory', {
        backend: 'off',
        mode: 'turn',
      })
    );
  });
});
