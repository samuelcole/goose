import { beforeEach, describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { IntlTestWrapper } from '../../i18n/test-utils';
import * as gate from '../../acp/actionGate';
import * as levels from '../../acp/siteLevels';
import { ApprovalPromptDialog, LevelBadge, LevelStrip } from './ActingControls';
import LevelChangeNote from '../LevelChangeNote';
import ActingLevelsCard from '../settings/app/ActingLevelsCard';
import CeilingQuestion from '../onboarding/CeilingQuestion';

const ORIGIN = 'https://shop.example';

describe('acting controls', () => {
  beforeEach(() => {
    levels.resetSiteLevelsForTests();
    gate.resetActionGateForTests();
  });

  it('shows the proposed call, flags a destructive one, and answers with the button pressed', async () => {
    const { answer } = gate.askApproval({
      kind: 'actions',
      sessionId: 's1',
      origin: ORIGIN,
      actions: [{ tool: 'prepare_hold', args: { title: 'Hatchet' }, destructive: true }],
    });
    render(<ApprovalPromptDialog sessionId="s1" />, { wrapper: IntlTestWrapper });
    expect(screen.getByText(/wants to do this on https:\/\/shop.example/)).toBeInTheDocument();
    expect(screen.getByText('prepare_hold')).toBeInTheDocument();
    expect(screen.getByText(/Hatchet/)).toBeInTheDocument();
    expect(screen.getByText(/always asks/)).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole('button', { name: "Let's talk" }));
    expect(await answer).toBe('talk');
    expect(screen.queryByTestId('acting-approval')).not.toBeInTheDocument();
  });

  it("shows a level request's reason", async () => {
    levels.setOverallPrefs({ ceiling: 4 });
    const pending = gate.requestLevel('s1', ORIGIN, 4, 'forty holds to place');
    render(<ApprovalPromptDialog sessionId="s1" />, { wrapper: IntlTestWrapper });
    expect(await screen.findByText(/from level 3 to level 4/)).toBeInTheDocument();
    expect(screen.getByText(/forty holds to place/)).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Yes' }));
    await pending;
    expect(levels.currentLevel('s1', ORIGIN)).toBe(4);
  });

  it('shows the level and ceiling beside the pane, and lets the user change both', async () => {
    const user = userEvent.setup();
    render(
      <>
        <LevelBadge sessionId="s1" origin={ORIGIN} open onToggle={() => {}} />
        <LevelStrip sessionId="s1" origin={ORIGIN} />
      </>,
      { wrapper: IntlTestWrapper }
    );
    expect(screen.getByTestId('acting-level')).toHaveTextContent('Level 3 of 3');
    await user.selectOptions(screen.getByLabelText('Most this site may use'), '2');
    expect(levels.ceilingFor(ORIGIN)).toBe(2);
    expect(screen.getByTestId('acting-level')).toHaveTextContent('Level 2 of 2');
    await user.selectOptions(screen.getByLabelText('Level here'), '1');
    expect(levels.currentLevel('s1', ORIGIN)).toBe(1);
  });

  it("notes the agent's change under its call, with an undo", async () => {
    levels.setOverallPrefs({ ceiling: 4, askBeforeRaising: false });
    await gate.requestLevel('s1', ORIGIN, 4, 'forty holds');
    render(
      <LevelChangeNote
        sessionId="s1"
        toolName="pages__set_site_level"
        args={{ level: 4, reason: 'forty holds' }}
      />,
      { wrapper: IntlTestWrapper }
    );
    expect(screen.getByTestId('acting-level-change')).toHaveTextContent(
      'moved https://shop.example from level 3 to 4'
    );
    await userEvent.setup().click(screen.getByRole('button', { name: 'Undo' }));
    expect(levels.currentLevel('s1', ORIGIN)).toBe(3);
    expect(screen.getByText('Undone')).toBeInTheDocument();
  });

  it('sets the overall ceiling and the ask switch in Settings, and lists site settings', async () => {
    const user = userEvent.setup();
    levels.setOriginPrefs('https://bank.example', { ceiling: 1, askBeforeRaising: true });
    render(<ActingLevelsCard />, { wrapper: IntlTestWrapper });
    await user.selectOptions(screen.getByLabelText('Most your agent may do'), '4');
    expect(levels.getActingPrefs()).toMatchObject({ ceiling: 4, answered: true });
    await user.click(screen.getByRole('switch', { name: 'Ask before moving up' }));
    expect(levels.getActingPrefs().askBeforeRaising).toBe(false);
    expect(screen.getByText('https://bank.example')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Remove' }));
    expect(levels.getActingPrefs().origins).toEqual({});
  });

  it('asks the ceiling at onboarding, starting at 3', async () => {
    render(<CeilingQuestion />, { wrapper: IntlTestWrapper });
    expect(screen.getByRole('radio', { name: '3 · Act with my OK' })).toBeChecked();
    await userEvent.setup().click(screen.getByRole('radio', { name: '1 · Only guide me' }));
    expect(levels.getActingPrefs()).toMatchObject({ ceiling: 1, answered: true });
  });
});
