import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { IntlTestWrapper } from '../../i18n/test-utils';
import type { SessionListItem } from '../../acp/sessions';
import type { ProjectGroup } from '../../utils/projectSessions';

const developerModeState = vi.hoisted(() => ({ enabled: false }));

vi.mock('../../skink/developerMode', () => ({
  useDeveloperMode: () => ({ enabled: developerModeState.enabled, setEnabled: vi.fn() }),
}));

vi.mock('../ConfigContext', () => ({
  useConfig: () => ({ extensionsList: [] }),
}));

vi.mock('../../acp/sessions', () => ({
  acpRenameSession: vi.fn(),
}));

vi.mock('react-router', () => ({
  useLocation: () => ({ pathname: '/' }),
}));

const navigationSessionsState = vi.hoisted(() => ({
  recentSessions: [] as SessionListItem[],
  recentSessionsByProject: [] as ProjectGroup[],
}));

vi.mock('../../hooks/useNavigationSessions', () => ({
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

vi.mock('./NavigationContext', () => ({
  useNavigationContext: () => ({ isNavExpanded: true }),
}));

import { Navigation } from './NavigationPanel';

function session(id: string, workingDir: string): SessionListItem {
  return {
    id,
    name: `Session ${id}`,
    workingDir,
    updatedAt: '2026-11-13T00:00:00Z',
    messageCount: 1,
    createdAt: '2026-11-13T00:00:00Z',
  };
}

function renderNavigation() {
  return render(<Navigation activeLiveVoiceSessionId={null} />, { wrapper: IntlTestWrapper });
}

describe('Navigation', () => {
  beforeEach(() => {
    developerModeState.enabled = false;
    navigationSessionsState.recentSessions = [];
    navigationSessionsState.recentSessionsByProject = [];
  });

  it('hides recipes, skills, scheduler and extensions when Developer mode is off', () => {
    developerModeState.enabled = false;
    renderNavigation();

    expect(screen.queryByText('Recipes')).not.toBeInTheDocument();
    expect(screen.queryByText('Skills')).not.toBeInTheDocument();
    expect(screen.queryByText('Scheduler')).not.toBeInTheDocument();
    expect(screen.queryByText('Extensions')).not.toBeInTheDocument();

    expect(screen.getByText('New Chat')).toBeInTheDocument();
    expect(screen.getByText('Session History')).toBeInTheDocument();
    expect(screen.getByText('Settings')).toBeInTheDocument();
  });

  it('shows recipes, skills, scheduler and extensions when Developer mode is on', () => {
    developerModeState.enabled = true;
    renderNavigation();

    expect(screen.getByText('Recipes')).toBeInTheDocument();
    expect(screen.getByText('Skills')).toBeInTheDocument();
    expect(screen.getByText('Scheduler')).toBeInTheDocument();
    expect(screen.getByText('Extensions')).toBeInTheDocument();
  });

  it('shows a flat recent session list, not grouped by project, when Developer mode is off', () => {
    developerModeState.enabled = false;
    navigationSessionsState.recentSessions = [
      session('a', '/projects/website'),
      session('b', '/projects/payments'),
    ];
    navigationSessionsState.recentSessionsByProject = [
      {
        path: '/projects/website',
        label: 'website',
        sessions: [session('a', '/projects/website')],
        lastActivityAt: '',
      },
      {
        path: '/projects/payments',
        label: 'payments',
        sessions: [session('b', '/projects/payments')],
        lastActivityAt: '',
      },
    ];
    renderNavigation();

    expect(screen.getByText('Session a')).toBeInTheDocument();
    expect(screen.getByText('Session b')).toBeInTheDocument();
    expect(screen.queryByText('website')).not.toBeInTheDocument();
    expect(screen.queryByText('payments')).not.toBeInTheDocument();
  });

  it('groups the recent session list by project when Developer mode is on', () => {
    developerModeState.enabled = true;
    navigationSessionsState.recentSessions = [
      session('a', '/projects/website'),
      session('b', '/projects/payments'),
    ];
    navigationSessionsState.recentSessionsByProject = [
      {
        path: '/projects/website',
        label: 'website',
        sessions: [session('a', '/projects/website')],
        lastActivityAt: '',
      },
      {
        path: '/projects/payments',
        label: 'payments',
        sessions: [session('b', '/projects/payments')],
        lastActivityAt: '',
      },
    ];
    renderNavigation();

    expect(screen.getByText('website')).toBeInTheDocument();
    expect(screen.getByText('payments')).toBeInTheDocument();
  });

  it('marks a chat with a question waiting for the user', async () => {
    const pageGrants = await import('../../acp/pageGrants');
    pageGrants.resetPageGrantsForTests();
    navigationSessionsState.recentSessions = [
      session('a', '/projects/website'),
      session('b', '/projects/website'),
    ];
    pageGrants.noteUngrantedOffer('b', 'https://tale.fyi');
    renderNavigation();
    const markers = screen.getAllByTestId('session-question-marker');
    expect(markers).toHaveLength(1);
    expect(markers[0].closest('div')?.textContent).toContain('Session b');
    expect(markers[0]).toHaveAccessibleName('Waiting for your answer');
    pageGrants.resetPageGrantsForTests();
  });

  it('marks the Chats heading while it is collapsed and a chat in it has a question', async () => {
    const pageGrants = await import('../../acp/pageGrants');
    pageGrants.resetPageGrantsForTests();
    navigationSessionsState.recentSessions = [session('b', '/projects/website')];
    pageGrants.noteUngrantedOffer('b', 'https://tale.fyi');
    renderNavigation();
    fireEvent.click(screen.getByRole('button', { name: /chats/i }));
    expect(screen.queryByText('Session b')).not.toBeInTheDocument();
    const marker = screen.getByTestId('session-question-marker');
    expect(marker.closest('button')).toHaveTextContent(/chats/i);
    pageGrants.resetPageGrantsForTests();
  });

  it('marks a collapsed project while a chat in it has a question', async () => {
    const pageGrants = await import('../../acp/pageGrants');
    pageGrants.resetPageGrantsForTests();
    developerModeState.enabled = true;
    navigationSessionsState.recentSessions = [
      session('a', '/projects/website'),
      session('b', '/projects/payments'),
    ];
    navigationSessionsState.recentSessionsByProject = [
      {
        path: '/projects/website',
        label: 'website',
        sessions: [session('a', '/projects/website')],
        lastActivityAt: '',
      },
      {
        path: '/projects/payments',
        label: 'payments',
        sessions: [session('b', '/projects/payments')],
        lastActivityAt: '',
      },
    ];
    pageGrants.noteUngrantedOffer('b', 'https://tale.fyi');
    renderNavigation();
    fireEvent.click(screen.getByText('payments'));
    expect(screen.queryByText('Session b')).not.toBeInTheDocument();
    const marker = screen.getByTestId('session-question-marker');
    expect(marker.closest('button')).toHaveTextContent('payments');
    fireEvent.click(screen.getByText('website'));
    expect(screen.getAllByTestId('session-question-marker')).toHaveLength(1);
    pageGrants.resetPageGrantsForTests();
  });
});
