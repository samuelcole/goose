import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { IntlTestWrapper } from '../../i18n/test-utils';
import * as gate from '../../acp/actionGate';
import * as pageGrants from '../../acp/pageGrants';
import * as agentGrants from '../../acp/agentGrants';
import { PendingQuestions, PendingQuestionsElsewhere } from './PendingQuestions';

function renderQuestions(sessionId = 's1') {
  return render(<PendingQuestions sessionId={sessionId} />, { wrapper: IntlTestWrapper });
}

function card(kind: string) {
  return screen.getByTestId(`question-${kind}`);
}

beforeEach(() => {
  pageGrants.resetPageGrantsForTests();
  agentGrants.resetAgentGrantsForTests();
  gate.resetActionGateForTests();
  localStorage.clear();
});

describe('permission questions in the chat', () => {
  it('asks about a site offering tools as a card naming the site, and grants on This session', () => {
    pageGrants.noteUngrantedOffer('s1', 'https://tale.fyi');
    renderQuestions();
    const offer = card('site-offer');
    expect(within(offer).getByTestId('question-asker')).toHaveTextContent('tale.fyi');
    expect(offer).toHaveTextContent('tale.fyi offers its own tools to your agent');
    fireEvent.click(within(offer).getByRole('button', { name: 'This session' }));
    expect(pageGrants.hasGrant('s1', 'https://tale.fyi')).toBe(true);
    expect(screen.queryByTestId('question-site-offer')).toBeNull();
  });

  it('names a site that is not https by its full origin, so it never passes for the https one', () => {
    pageGrants.noteUngrantedOffer('s1', 'http://tale.fyi');
    renderQuestions();
    expect(within(card('site-offer')).getByTestId('question-asker')).toHaveTextContent(
      'http://tale.fyi asks'
    );
    expect(card('site-offer')).toHaveTextContent('http://tale.fyi offers its own tools');
  });

  it('remembers Always for the site', () => {
    pageGrants.noteUngrantedOffer('s1', 'https://tale.fyi');
    renderQuestions();
    fireEvent.click(within(card('site-offer')).getByRole('button', { name: 'Always' }));
    expect(pageGrants.grantScope('s1', 'https://tale.fyi')).toBe('always');
  });

  it('lets the user put a site offer away with Not now, granting nothing and not asking again this session', () => {
    pageGrants.noteUngrantedOffer('s1', 'https://tale.fyi');
    renderQuestions();
    fireEvent.click(within(card('site-offer')).getByRole('button', { name: 'Not now' }));
    expect(screen.queryByTestId('question-site-offer')).toBeNull();
    expect(pageGrants.hasGrant('s1', 'https://tale.fyi')).toBe(false);

    act(() => pageGrants.noteUngrantedOffer('s1', 'https://tale.fyi'));
    expect(screen.queryByTestId('question-site-offer')).toBeNull();

    act(() => pageGrants.noteUngrantedOffer('s1', 'https://other.example'));
    expect(card('site-offer')).toHaveTextContent('other.example');
  });

  it('asks the site-access question as a card, and the answer resolves it', async () => {
    const answer = pageGrants.requestGrant('s1', 'https://tale.fyi');
    renderQuestions();
    const access = card('site-access');
    expect(within(access).getByTestId('question-asker')).toHaveTextContent('tale.fyi');
    fireEvent.click(within(access).getByRole('button', { name: 'No' }));
    await expect(answer).resolves.toBe('no');
    expect(screen.queryByTestId('question-site-access')).toBeNull();
  });

  it('shows a site asking to use your agent alongside the site-access question, each answered on its own', async () => {
    void pageGrants.requestGrant('s1', 'https://tale.fyi');
    const asked = agentGrants.requestAgentPermissions(
      's1',
      'd1',
      'https://tale.fyi',
      ['model:prompt'],
      'to summarise chapters'
    );
    renderQuestions();
    expect(card('site-access')).toBeTruthy();
    const agent = card('agent-grant');
    expect(within(agent).getByTestId('question-asker')).toHaveTextContent('tale.fyi');
    expect(agent).toHaveTextContent('Send prompts to your model');

    act(() => {
      fireEvent.click(within(agent).getByRole('button', { name: 'This session' }));
    });
    await asked;
    expect(screen.queryByTestId('question-agent-grant')).toBeNull();
    expect(card('site-access')).toBeTruthy();
  });

  it("asks the agent's request to act as a card that says the agent is asking", async () => {
    let asked!: ReturnType<typeof gate.askApproval>;
    act(() => {
      asked = gate.askApproval({
        kind: 'actions',
        sessionId: 's1',
        origin: 'https://tale.fyi',
        actions: [{ tool: 'publish', args: { id: 7 }, alwaysAsks: ['agent'] }],
      });
    });
    renderQuestions();
    const approval = card('acting-approval');
    expect(within(approval).getByTestId('question-asker')).toHaveTextContent('Your agent');
    expect(approval).toHaveTextContent('publish');
    fireEvent.click(within(approval).getByRole('button', { name: 'Yes' }));
    await expect(asked.answer).resolves.toBe('yes');
  });

  it('never covers the app with a modal', async () => {
    pageGrants.noteUngrantedOffer('s1', 'https://tale.fyi');
    void pageGrants.requestGrant('s1', 'https://tale.fyi');
    void agentGrants.requestAgentPermissions('s1', 'd1', 'https://tale.fyi', ['model:prompt'], '');
    act(() => {
      gate.askApproval({
        kind: 'level',
        sessionId: 's1',
        origin: 'https://tale.fyi',
        from: 1,
        to: 3,
        reason: 'to fill the form',
      });
    });
    const { container } = renderQuestions();
    expect(container.querySelector('[aria-modal="true"]')).toBeNull();
    expect(container.querySelector('.fixed')).toBeNull();
    expect(screen.getAllByTestId(/^question-/).length).toBeGreaterThanOrEqual(4);
  });

  it("shows only this chat's questions", () => {
    pageGrants.noteUngrantedOffer('s2', 'https://tale.fyi');
    void pageGrants.requestGrant('s2', 'https://tale.fyi');
    renderQuestions('s1');
    expect(screen.queryByTestId('question-site-offer')).toBeNull();
    expect(screen.queryByTestId('question-site-access')).toBeNull();
  });
});

describe('a question in a chat out of view', () => {
  it('announces new questions politely to screen readers', () => {
    pageGrants.noteUngrantedOffer('s1', 'https://tale.fyi');
    const { container } = renderQuestions();
    expect(container.querySelector('[aria-live="polite"]')).toContainElement(card('site-offer'));
  });

  it('keeps the live region in place before any question arrives, so the first one is announced', () => {
    const { container } = renderQuestions();
    expect(container.querySelector('[aria-live="polite"]')).not.toBeNull();
  });

  it('marks the sidebar button while another chat has a question, but not for the chat in view', () => {
    const view = (active: string) =>
      render(<PendingQuestionsElsewhere activeSessionId={active} />, {
        wrapper: IntlTestWrapper,
      });
    pageGrants.noteUngrantedOffer('s1', 'https://tale.fyi');
    const { unmount } = view('s1');
    expect(screen.queryByTestId('session-question-marker')).toBeNull();
    unmount();
    view('s2');
    expect(screen.getByTestId('session-question-marker')).toHaveAccessibleName(
      'Waiting for your answer'
    );
  });

  it("takes another chat's offer down when Always covers it, but not for This session", () => {
    pageGrants.noteUngrantedOffer('s1', 'https://tale.fyi');
    pageGrants.noteUngrantedOffer('s2', 'https://tale.fyi');
    pageGrants.answerBanner('s1', 'session');
    expect(pageGrants.getBanner('s2')).not.toBeNull();
    pageGrants.noteUngrantedOffer('s3', 'https://tale.fyi');
    pageGrants.answerBanner('s3', 'always');
    expect(pageGrants.getBanner('s2')).toBeNull();
  });
});

describe('hasPendingQuestion', () => {
  it('is true while any question for the chat waits, and false once answered', async () => {
    const { hasPendingQuestion } = await import('./PendingQuestions');
    expect(hasPendingQuestion('s1')).toBe(false);
    pageGrants.noteUngrantedOffer('s1', 'https://tale.fyi');
    expect(hasPendingQuestion('s1')).toBe(true);
    expect(hasPendingQuestion('s2')).toBe(false);
    pageGrants.dismissOffer('s1');
    expect(hasPendingQuestion('s1')).toBe(false);
  });
});
