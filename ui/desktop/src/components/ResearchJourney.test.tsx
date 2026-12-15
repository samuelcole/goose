import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { IntlTestWrapper } from '../i18n/test-utils';
import type { SearchTrail } from '../acp/searchTrail';
import ResearchJourney from './ResearchJourney';

const reopenPageInPane = vi.fn();
vi.mock('../acp/webPane', () => ({
  reopenPageInPane: (...args: unknown[]) => reopenPageInPane(...args),
}));

function renderJourney(trail: SearchTrail | undefined) {
  return render(
    <IntlTestWrapper>
      <ResearchJourney
        sessionId="s1"
        turn={trail ? { request: null, earlierMessages: 0, searchTrail: trail } : undefined}
      />
    </IntlTestWrapper>
  );
}

const TRAIL: SearchTrail = {
  searches: [
    {
      searchId: 's-oscars',
      query: 'best picture 2026',
      results: [
        { rank: 1, title: 'Oscars', url: 'https://oscars.org/2026', snippet: '...' },
        { rank: 2, title: 'NPR', url: 'https://npr.org/2026', snippet: '...' },
      ],
    },
    {
      searchId: 's-empty',
      query: 'a dead end query',
      results: [{ rank: 1, title: 'Blocked', url: 'https://blocked.example/x', snippet: '...' }],
    },
  ],
  pages: [
    {
      url: 'https://oscars.org/2026',
      searchId: 's-oscars',
      rank: 1,
      status: 'cited',
      quotedText: 'Best Picture goes to...',
    },
    { url: 'https://npr.org/2026', searchId: 's-oscars', rank: 2, status: 'opened' },
    {
      url: 'https://blocked.example/x',
      searchId: 's-empty',
      rank: 1,
      status: 'failed',
      reason: 'blocked',
    },
  ],
};

describe('ResearchJourney', () => {
  it('renders nothing when the turn did no searches', () => {
    const { container } = renderJourney(undefined);
    expect(container).toBeEmptyDOMElement();
  });

  it('renders nothing for an empty search trail', () => {
    const { container } = renderJourney({ searches: [], pages: [] });
    expect(container).toBeEmptyDOMElement();
  });

  it('shows a collapsed count of searches and pages', () => {
    renderJourney(TRAIL);
    expect(screen.getByText(/How this was found/)).toHaveTextContent('2 searches, 3 pages');
    expect(screen.queryByText(/Searched for/)).not.toBeInTheDocument();
  });

  it('expands to a plain-words timeline, including the quoted passage and a dead end', () => {
    renderJourney(TRAIL);
    fireEvent.click(screen.getByText(/How this was found/));

    expect(screen.getByText(/Searched for.*best picture 2026.*2 results/)).toBeInTheDocument();
    expect(screen.getByText(/oscars\.org.*Cited/)).toBeInTheDocument();
    expect(screen.getByText(/npr\.org.*Opened/)).toBeInTheDocument();
    expect(screen.getByText('“Best Picture goes to...”')).toBeInTheDocument();
    expect(screen.getByText(/blocked\.example.*Needed sign-in/)).toBeInTheDocument();
    expect(screen.queryByText(/No useful results/)).not.toBeInTheDocument();
  });

  it('shows a search with no linked pages as having no useful results', () => {
    const trail: SearchTrail = {
      searches: [{ searchId: 's-1', query: 'nothing here', results: [] }],
      pages: [],
    };
    renderJourney(trail);
    fireEvent.click(screen.getByText(/How this was found/));
    expect(screen.getByText(/No useful results/)).toBeInTheDocument();
  });

  it('reopens an opened or cited page at its quoted passage on click', () => {
    renderJourney(TRAIL);
    fireEvent.click(screen.getByText(/How this was found/));
    fireEvent.click(screen.getByText(/oscars\.org.*Cited/));
    expect(reopenPageInPane).toHaveBeenCalledWith(
      's1',
      'https://oscars.org/2026',
      'Best Picture goes to...'
    );
  });

  it('never tries to reopen a dead end', () => {
    renderJourney(TRAIL);
    fireEvent.click(screen.getByText(/How this was found/));
    fireEvent.click(screen.getByText(/blocked\.example.*Needed sign-in/));
    expect(reopenPageInPane).not.toHaveBeenCalled();
  });
});
