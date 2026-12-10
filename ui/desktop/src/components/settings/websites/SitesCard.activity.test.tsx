import { beforeEach, describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { IntlTestWrapper } from '../../../i18n/test-utils';
import {
  receiptOrigins,
  recordReceipt,
  resetSiteReceiptsForTests,
} from '../../../acp/siteReceipts';
import { installFakeMapMemory } from '../../../acp/__tests__/fakeMapMemory';
import SiteHistoryCard from './SitesCard';

describe('SitesCard: what a site received', () => {
  beforeEach(() => {
    localStorage.clear();
    installFakeMapMemory();
    resetSiteReceiptsForTests();
  });

  it('lists everything a site received and clears one site on request', () => {
    recordReceipt({
      id: 'a',
      origin: 'https://tale.fyi',
      sessionId: 's1',
      kind: 'page',
      tool: 'point_at',
      exposedName: 'tale_fyi_page__point_at',
      received: { passage: 'p20' },
    });
    recordReceipt({
      id: 'b',
      origin: 'https://other.example',
      sessionId: 's1',
      kind: 'visit',
      tool: 'webpane_open',
      exposedName: 'webpane_open',
      received: { url: 'https://other.example/' },
    });
    render(
      <IntlTestWrapper>
        <SiteHistoryCard />
      </IntlTestWrapper>
    );

    fireEvent.click(screen.getByRole('button', { name: /^tale\.fyi/ }));
    expect(screen.getByTestId('site-history-https://tale.fyi').textContent).toContain(
      'passage = p20'
    );

    fireEvent.click(screen.getByRole('button', { name: /clear tale\.fyi/i }));
    expect(receiptOrigins()).toEqual(['https://other.example']);
    // An open entry stays until it's closed, so nothing open in it vanishes.
    expect(screen.queryByTestId('site-history-https://tale.fyi')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^tale\.fyi/ }));
    expect(screen.queryByRole('button', { name: /^tale\.fyi/ })).toBeNull();
  });

  it('marks calls that failed and may not have arrived', () => {
    recordReceipt({
      id: 'c1',
      origin: 'https://tale.fyi',
      sessionId: 's1',
      kind: 'site_server',
      tool: 'outline_tale',
      exposedName: 'outline_tale',
      received: { path: 'walden' },
      failed: true,
    });
    render(
      <IntlTestWrapper>
        <SiteHistoryCard />
      </IntlTestWrapper>
    );
    fireEvent.click(screen.getByRole('button', { name: /^tale\.fyi/ }));
    expect(screen.getByTestId('site-history-https://tale.fyi').textContent).toContain(
      'outline_tale: path = walden (failed; may not have arrived)'
    );
  });

  it('says so when there are no sites yet', async () => {
    render(
      <IntlTestWrapper>
        <SiteHistoryCard />
      </IntlTestWrapper>
    );
    expect(await screen.findByText(/no sites yet/i)).toBeTruthy();
  });
});
