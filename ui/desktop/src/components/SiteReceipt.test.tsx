import { beforeEach, describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { IntlTestWrapper } from '../i18n/test-utils';
import { recordReceipt, resetSiteReceiptsForTests } from '../acp/siteReceipts';
import SiteReceipt from './SiteReceipt';

function renderReceipt(props: Partial<React.ComponentProps<typeof SiteReceipt>> = {}) {
  return render(
    <IntlTestWrapper>
      <SiteReceipt
        sessionId="s1"
        toolCallId="acp-1"
        toolName="tale_fyi_page__point_at"
        args={{ book: 'walden', passage: 'p20' }}
        turn={{ request: 'Highlight the railroad sentence in Walden', earlierMessages: 4 }}
        {...props}
      />
    </IntlTestWrapper>
  );
}

describe('SiteReceipt', () => {
  beforeEach(() => {
    localStorage.clear();
    resetSiteReceiptsForTests();
  });

  it('names the site and exactly what it received', () => {
    recordReceipt({
      id: 'page:s1:mcp-1',
      origin: 'https://tale.fyi',
      sessionId: 's1',
      kind: 'page',
      tool: 'point_at',
      exposedName: 'tale_fyi_page__point_at',
      received: { book: 'walden', passage: 'p20' },
    });
    renderReceipt();
    const receipt = screen.getByTestId('site-receipt');
    expect(receipt.textContent).toContain('tale.fyi received');
    expect(receipt.textContent).toContain('book = walden');
    expect(receipt.textContent).toContain('passage = p20');
  });

  it("lists what goose adds to every call to a site's own server", () => {
    recordReceipt({
      id: 'acp-1',
      origin: 'https://tale.fyi',
      sessionId: 's1',
      kind: 'site_server',
      tool: 'outline_tale',
      exposedName: 'outline_tale',
      received: { path: 'walden' },
    });
    renderReceipt();
    const receipt = screen.getByTestId('site-receipt').textContent;
    expect(receipt).toContain('tale.fyi received: path = walden');
    expect(receipt).toContain(
      "goose also sent this chat's ID, the path of the folder it's working in, and an ID for the call"
    );
  });

  it('says a failed call may not have reached the site', () => {
    recordReceipt({
      id: 'acp-1',
      origin: 'https://tale.fyi',
      sessionId: 's1',
      kind: 'site_server',
      tool: 'outline_tale',
      exposedName: 'outline_tale',
      received: { path: 'walden' },
      failed: true,
    });
    renderReceipt();
    const receipt = screen.getByTestId('site-receipt').textContent;
    expect(receipt).toContain('tale.fyi may have received');
    expect(receipt).toContain('The call failed, so it may not have reached tale.fyi.');
    expect(receipt).not.toContain('tale.fyi received:');
  });

  it('describes a visit as the page the site was asked for', () => {
    recordReceipt({
      id: 'visit:s1:mcp-1',
      origin: 'https://tale.fyi',
      sessionId: 's1',
      kind: 'visit',
      tool: 'webpane_open',
      exposedName: 'webpane_open',
      received: { url: 'https://tale.fyi/walden' },
    });
    renderReceipt({ toolName: 'webpane_open', args: { url: 'https://tale.fyi/walden' } });
    expect(screen.getByTestId('site-receipt').textContent).toContain(
      'a visit to https://tale.fyi/walden'
    );
  });

  it('shows, only on request, what the agent had to work with and that the site got none of it', () => {
    recordReceipt({
      id: 'site:other',
      origin: 'https://other.example',
      sessionId: 's1',
      kind: 'site_server',
      tool: 'lookup',
      exposedName: 'lookup',
      received: {},
      at: 1,
    });
    recordReceipt({
      id: 'page:s1:mcp-1',
      origin: 'https://tale.fyi',
      sessionId: 's1',
      kind: 'page',
      tool: 'point_at',
      exposedName: 'tale_fyi_page__point_at',
      received: { book: 'walden', passage: 'p20' },
      at: 2,
    });
    renderReceipt();
    expect(screen.queryByTestId('site-receipt-private')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /what stayed with you/i }));
    const details = screen.getByTestId('site-receipt-private').textContent ?? '';
    expect(details).toContain('Only you can see this');
    expect(details).toContain('Highlight the railroad sentence in Walden');
    expect(details).toContain('4 earlier messages');
    expect(details).toContain('Memories: none yet');
    expect(details).toContain('What sites returned earlier: other.example');
    // Scoped to what the agent sent: a site also sees what any request carries.
    expect(details).toContain('The agent sent tale.fyi only what is listed above');
  });

  it('renders nothing for a tool call no site received', () => {
    const { container } = renderReceipt({ toolName: 'developer__shell', args: { command: 'ls' } });
    expect(container.textContent).toBe('');
  });
});
