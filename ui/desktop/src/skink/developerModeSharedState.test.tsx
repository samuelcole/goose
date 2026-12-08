/**
 * Proves the Settings switch and the navigation sidebar share one Developer
 * mode state through `DeveloperModeProvider`: flipping the switch in one part
 * of the tree is immediately visible in another, with no reload or re-fetch.
 */
import { act, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import userEvent from '@testing-library/user-event';
import { IntlTestWrapper } from '../i18n/test-utils';
import { ThemeProvider } from '../contexts/ThemeContext';
import type { SessionListItem } from '../acp/sessions';
import type { ProjectGroup } from '../utils/projectSessions';

const { setExtensionEnabledMock } = vi.hoisted(() => ({
  setExtensionEnabledMock: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../acp/config', () => ({
  acpUpsertConfig: vi.fn().mockResolvedValue(undefined),
}));

const stableExtensionsList = vi.hoisted(() => [] as unknown[]);

vi.mock('../components/ConfigContext', () => ({
  useConfig: () => ({
    setExtensionEnabled: setExtensionEnabledMock,
    extensionsList: stableExtensionsList,
  }),
}));

vi.mock('../acp/sessions', () => ({
  acpRenameSession: vi.fn(),
}));

vi.mock('react-router', () => ({
  useLocation: () => ({ pathname: '/' }),
}));

const navigationSessionsState = vi.hoisted(() => ({
  recentSessions: [] as SessionListItem[],
  recentSessionsByProject: [] as ProjectGroup[],
}));

vi.mock('../hooks/useNavigationSessions', () => ({
  useNavigationSessions: () => ({
    recentSessions: navigationSessionsState.recentSessions,
    recentSessionsByProject: navigationSessionsState.recentSessionsByProject,
    isLoadingSessions: false,
    activeSessionId: undefined,
    fetchSessions: vi.fn(),
    handleNavClick: vi.fn(),
    handleSessionClick: vi.fn(),
  }),
}));

vi.mock('../components/Layout/NavigationContext', () => ({
  useNavigationContext: () => ({ isNavExpanded: true }),
}));

vi.mock('../components/settings/app/UpdateSection', () => ({
  default: () => null,
}));

import { DeveloperModeProvider } from './developerMode';
import { Navigation } from '../components/Layout/NavigationPanel';
import AppSettingsSection from '../components/settings/app/AppSettingsSection';

function renderSettingsAndNav() {
  return render(
    <ThemeProvider>
      <DeveloperModeProvider>
        <AppSettingsSection />
        <Navigation activeLiveVoiceSessionId={null} />
      </DeveloperModeProvider>
    </ThemeProvider>,
    { wrapper: IntlTestWrapper }
  );
}

describe('Developer mode switch and navigation share state', () => {
  beforeEach(() => {
    const settings: Record<string, unknown> = { developerMode: false };
    vi.spyOn(window.electron, 'getSetting').mockImplementation(
      (key: string) => Promise.resolve(settings[key]) as never
    );
    vi.spyOn(window.electron, 'setSetting').mockImplementation(async (key: string, value) => {
      settings[key] = value;
    });
    window.electron.getMenuBarIconState = vi.fn().mockResolvedValue(true);
    window.electron.getWakelockState = vi.fn().mockResolvedValue(true);
    window.electron.getDockIconState = vi.fn().mockResolvedValue(true);
    window.electron.setMenuBarIcon = vi.fn().mockResolvedValue(true);
    window.electron.setDockIcon = vi.fn().mockResolvedValue(true);
    window.electron.setWakelock = vi.fn().mockResolvedValue(true);
    window.electron.openNotificationsSettings = vi.fn().mockResolvedValue(undefined);
    window.electron.defaultBrowser = {
      get: vi.fn().mockResolvedValue({ isDefault: false, canBeDefault: false }),
      set: vi.fn().mockResolvedValue(undefined),
    };
    window.appConfig = { get: vi.fn().mockReturnValue(null) } as unknown as typeof window.appConfig;
    navigationSessionsState.recentSessions = [];
    navigationSessionsState.recentSessionsByProject = [];
  });

  it('turning the switch on reveals the hidden nav items in the same render tree', async () => {
    const user = userEvent.setup();
    renderSettingsAndNav();

    await waitFor(() => expect(screen.queryByText('Recipes')).not.toBeInTheDocument());

    const toggle = screen.getByRole('switch', { name: 'Developer mode' });
    await act(async () => {
      await user.click(toggle);
    });

    await waitFor(() => expect(screen.getByText('Recipes')).toBeInTheDocument());
    expect(screen.getByText('Skills')).toBeInTheDocument();
    expect(screen.getByText('Scheduler')).toBeInTheDocument();
    expect(screen.getByText('Extensions')).toBeInTheDocument();
  });

  it('offers no telemetry opt-in in Settings', async () => {
    renderSettingsAndNav();

    await screen.findByRole('switch', { name: 'Developer mode' });
    expect(screen.queryByText('Anonymous usage data')).not.toBeInTheDocument();
  });
});
