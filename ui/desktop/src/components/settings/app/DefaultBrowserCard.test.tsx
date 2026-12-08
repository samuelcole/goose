import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import DefaultBrowserCard from './DefaultBrowserCard';
import { IntlTestWrapper } from '../../../i18n/test-utils';

type Status = { isDefault: boolean; canBeDefault: boolean };

function installBridge(...statuses: Status[]) {
  const get = vi.fn();
  for (const status of statuses) get.mockResolvedValueOnce(status);
  get.mockResolvedValue(statuses[statuses.length - 1]);
  const bridge = { get, set: vi.fn().mockResolvedValue(undefined) };
  (window.electron as unknown as { defaultBrowser: unknown }).defaultBrowser = bridge;
  return bridge;
}

const renderCard = () => render(<DefaultBrowserCard />, { wrapper: IntlTestWrapper });

describe('DefaultBrowserCard', () => {
  afterEach(() => {
    delete (window.electron as unknown as { defaultBrowser?: unknown }).defaultBrowser;
  });

  it('offers to make Skink the default browser', async () => {
    const bridge = installBridge(
      { isDefault: false, canBeDefault: true },
      { isDefault: true, canBeDefault: true }
    );
    renderCard();

    await userEvent.click(await screen.findByRole('button', { name: /default browser/i }));

    expect(bridge.set).toHaveBeenCalledTimes(1);
    expect(await screen.findByText(/is your default browser/i)).toBeInTheDocument();
  });

  it('says so when Skink already is the default', async () => {
    installBridge({ isDefault: true, canBeDefault: true });
    renderCard();

    expect(await screen.findByText(/is your default browser/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /default browser/i })).not.toBeInTheDocument();
  });

  it('checks again when the window comes back, after the system asked the user', async () => {
    installBridge(
      { isDefault: false, canBeDefault: true },
      { isDefault: true, canBeDefault: true }
    );
    renderCard();
    await screen.findByRole('button', { name: /default browser/i });

    window.dispatchEvent(new Event('focus'));

    expect(await screen.findByText(/is your default browser/i)).toBeInTheDocument();
  });

  it('explains that a development build cannot be the default', async () => {
    installBridge({ isDefault: false, canBeDefault: false });
    renderCard();

    expect(await screen.findByText(/only the installed app/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /default browser/i })).not.toBeInTheDocument();
  });
});
