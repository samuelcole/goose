import { beforeEach, describe, expect, it } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { IntlTestWrapper } from '../../i18n/test-utils';
import * as gate from '../../acp/actionGate';
import * as levels from '../../acp/siteLevels';
import { ApprovalQuestion, LevelBadge, LevelStrip } from './ActingControls';
import LevelChangeNote from '../LevelChangeNote';
import ActingLevelsCard from '../settings/websites/ActingLevelsCard';
import CeilingQuestion from '../onboarding/CeilingQuestion';

const ORIGIN = 'https://shop.example';

describe('acting controls', () => {
  beforeEach(() => {
    levels.resetSiteLevelsForTests();
    gate.resetActionGateForTests();
  });

  it('shows the proposed call, flags one that always asks, and answers with the button pressed', async () => {
    const { answer } = gate.askApproval({
      kind: 'actions',
      sessionId: 's1',
      origin: ORIGIN,
      actions: [{ tool: 'prepare_hold', args: { title: 'Hatchet' }, alwaysAsks: ['agent'] }],
    });
    render(<ApprovalQuestion sessionId="s1" />, { wrapper: IntlTestWrapper });
    expect(screen.getByText(/wants to do this on shop.example/)).toBeInTheDocument();
    expect(screen.getByText('prepare_hold')).toBeInTheDocument();
    expect(screen.getByText(/Hatchet/)).toBeInTheDocument();
    expect(screen.getByText(/always asks/)).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole('button', { name: "Let's talk" }));
    expect(await answer).toBe('talk');
    expect(screen.queryByTestId('question-acting-approval')).not.toBeInTheDocument();
  });

  it('names the real reason it always asks, never the generic one, and names every reason that applies (SKK-69)', () => {
    gate.askApproval({
      kind: 'actions',
      sessionId: 's1',
      origin: ORIGIN,
      actions: [
        { tool: 'send_comment', args: {}, alwaysAsks: ['form'] },
        { tool: 'show_card_number', args: {}, alwaysAsks: ['sensitive'] },
        { tool: 'type', args: {}, alwaysAsks: ['lineBreak'] },
        { tool: 'click', args: {}, alwaysAsks: ['unchecked'] },
        { tool: 'cancel_order', args: {}, alwaysAsks: ['site'] },
        { tool: 'delete_draft', args: {}, alwaysAsks: ['agent', 'form'] },
      ],
    });
    render(<ApprovalQuestion sessionId="s1" />, { wrapper: IntlTestWrapper });
    expect(screen.getByText('Sends a form: always asks.')).toBeInTheDocument();
    expect(screen.getByText('Near a password or payment field: always asks.')).toBeInTheDocument();
    expect(screen.getByText('A line break here can send: always asks.')).toBeInTheDocument();
    expect(
      screen.getByText("Skink couldn't check the page first: always asks.")
    ).toBeInTheDocument();
    expect(
      screen.getByText('The site says this may pay, post, send or delete: always asks.')
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'Your agent says this may pay, post, send or delete: always asks. Sends a form: always asks.'
      )
    ).toBeInTheDocument();
    expect(screen.queryByText('May pay, post, send or delete: always asks')).toBeNull();
  });

  it("shows the agent's own words for one of its own tools, marked as the agent's", async () => {
    gate.askApproval({
      kind: 'actions',
      sessionId: 's1',
      origin: ORIGIN,
      actions: [
        {
          tool: 'find_orders',
          args: { year: 2026 },
          alwaysAsks: [],
          yours: true,
          description: 'Looks up your recent orders. Changes nothing.',
        },
      ],
    });
    render(<ApprovalQuestion sessionId="s1" />, { wrapper: IntlTestWrapper });
    expect(screen.getByTestId('acting-your-tool')).toHaveTextContent(
      'A tool your agent made for this site. In its words: “Looks up your recent orders. Changes nothing.”'
    );
  });

  it('offers "don\'t ask again" only where the card says so, and answers with it', async () => {
    const yours = {
      tool: 'find_orders',
      args: {},
      alwaysAsks: [],
      yours: true,
      description: 'Looks up your recent orders.',
    };
    const plain = gate.askApproval({
      kind: 'actions',
      sessionId: 's1',
      origin: ORIGIN,
      actions: [yours],
    });
    const { unmount } = render(<ApprovalQuestion sessionId="s1" />, { wrapper: IntlTestWrapper });
    expect(screen.queryByRole('button', { name: /don't ask again/i })).toBeNull();
    plain.withdraw();
    unmount();

    const offered = gate.askApproval({
      kind: 'actions',
      sessionId: 's1',
      origin: ORIGIN,
      actions: [yours],
      offersAlways: true,
    });
    render(<ApprovalQuestion sessionId="s1" />, { wrapper: IntlTestWrapper });
    await userEvent
      .setup()
      .click(screen.getByRole('button', { name: "Yes, don't ask again for this tool" }));
    expect(await offered.answer).toBe('yes');
    expect(offered.always()).toBe(true);
  });

  it("shows a level request's reason", async () => {
    levels.setOverallPrefs({ ceiling: 4 });
    const pending = gate.requestLevel('s1', ORIGIN, 4, 'forty holds to place');
    render(<ApprovalQuestion sessionId="s1" />, { wrapper: IntlTestWrapper });
    expect(await screen.findByText(/from “Act with my OK” to “Just do it”/)).toBeInTheDocument();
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
    expect(screen.getByTestId('acting-level')).toHaveTextContent('Act with my OK');
    const ceiling = screen.getByLabelText('Most this site may use');
    expect(
      within(ceiling)
        .getAllByRole('option')
        .map((option) => option.textContent)
    ).toEqual([
      'Same as overall (Act with my OK)',
      'Only guide me',
      'Act with my OK',
      'Just do it',
    ]);
    expect(screen.queryByText('Point at things')).not.toBeInTheDocument();
    await user.selectOptions(ceiling, '1');
    expect(levels.ceilingFor(ORIGIN)).toBe(1);
    expect(screen.getByTestId('acting-level')).toHaveTextContent('Only guide me');
    await user.selectOptions(ceiling, '4');
    await user.selectOptions(screen.getByLabelText('Here, right now'), '1');
    expect(levels.currentLevel('s1', ORIGIN)).toBe(1);
  });

  it("notes the agent's change under its call, with an undo", async () => {
    levels.setOverallPrefs({ ceiling: 4, askBeforeRaising: false });
    await gate.requestLevel('s1', ORIGIN, 4, 'forty holds');
    render(
      <LevelChangeNote
        sessionId="s1"
        toolCallId="tool-1"
        toolName="pages__set_site_level"
        args={{ level: 'act_on_own', reason: 'forty holds' }}
      />,
      { wrapper: IntlTestWrapper }
    );
    expect(screen.getByTestId('acting-level-change')).toHaveTextContent(
      'changed https://shop.example from “Act with my OK” to “Just do it”'
    );
    await userEvent.setup().click(screen.getByRole('button', { name: 'Undo' }));
    expect(levels.currentLevel('s1', ORIGIN)).toBe(3);
    expect(screen.getByText('Undone')).toBeInTheDocument();
  });

  it('gives each of two identical level calls its own change, and offers undo only on the latest', async () => {
    levels.setOverallPrefs({ ceiling: 4, askBeforeRaising: false });
    await gate.requestLevel('s1', ORIGIN, 4, 'holds');
    levels.changeLevel('s1', ORIGIN, 3, 'user');
    await gate.requestLevel('s1', ORIGIN, 4, 'holds');
    const args = { level: 'act_on_own', reason: 'holds' };
    render(
      <>
        <LevelChangeNote sessionId="s1" toolCallId="t1" toolName="set_site_level" args={args} />
        <LevelChangeNote sessionId="s1" toolCallId="t2" toolName="set_site_level" args={args} />
      </>,
      { wrapper: IntlTestWrapper }
    );
    const notes = screen.getAllByTestId('acting-level-change');
    expect(notes).toHaveLength(2);
    expect(notes[0].querySelector('button')).toBeNull();
    expect(notes[1].querySelector('button')).not.toBeNull();
  });

  it('never shows a level number to the user', () => {
    levels.setOverallPrefs({ ceiling: 4 });
    gate.askApproval({
      kind: 'level',
      sessionId: 's1',
      origin: ORIGIN,
      from: 3,
      to: 4,
      reason: 'r',
    });
    render(
      <>
        <ApprovalQuestion sessionId="s1" />
        <LevelBadge sessionId="s1" origin={ORIGIN} open onToggle={() => {}} />
        <LevelStrip sessionId="s1" origin={ORIGIN} />
        <ActingLevelsCard />
        <CeilingQuestion />
      </>,
      { wrapper: IntlTestWrapper }
    );
    expect(document.body.textContent).not.toMatch(/level \d|\b[1-4] ·/i);
  });

  it('sets the overall ceiling and the ask switch in Settings, and lists site settings', async () => {
    const user = userEvent.setup();
    levels.setOriginPrefs('https://bank.example', { ceiling: 1, askBeforeRaising: true });
    render(<ActingLevelsCard />, { wrapper: IntlTestWrapper });
    expect(
      within(screen.getByLabelText('Most your agent may do'))
        .getAllByRole('option')
        .map((option) => option.textContent)
    ).toEqual(['Only guide me', 'Act with my OK', 'Just do it']);
    await user.selectOptions(screen.getByLabelText('Most your agent may do'), '4');
    expect(levels.getActingPrefs()).toMatchObject({ ceiling: 4 });
    await user.click(screen.getByRole('switch', { name: 'Ask before moving up' }));
    expect(levels.getActingPrefs().askBeforeRaising).toBe(false);
    expect(screen.getByText('https://bank.example')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Remove' }));
    expect(levels.getActingPrefs().origins).toEqual({});
  });

  it('asks the ceiling at onboarding, starting at 3', async () => {
    render(<CeilingQuestion />, { wrapper: IntlTestWrapper });
    const slider = screen.getByRole('slider');
    expect(slider).toHaveAttribute('aria-valuetext', 'Act with my OK');
    slider.focus();
    await userEvent.setup().keyboard('{Home}');
    expect(levels.getActingPrefs()).toMatchObject({ ceiling: 1 });
    expect(slider).toHaveAttribute('aria-valuetext', 'Only guide me');
  });
});
