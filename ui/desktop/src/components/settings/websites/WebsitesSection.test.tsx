import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { IntlTestWrapper } from '../../../i18n/test-utils';
import { installFakeMapMemory } from '../../../acp/__tests__/fakeMapMemory';
import WebsitesSection from './WebsitesSection';

describe('WebsitesSection', () => {
  it('holds the default browser, your sites, and the site permissions, in that order', async () => {
    installFakeMapMemory();
    (window.electron as unknown as { defaultBrowser: unknown }).defaultBrowser = {
      get: vi.fn().mockResolvedValue({ isDefault: false, canBeDefault: true }),
      set: vi.fn(),
    };
    render(
      <IntlTestWrapper>
        <WebsitesSection />
      </IntlTestWrapper>
    );
    const titles = [
      /^default browser$/i,
      /^your sites$/i,
      /^site access$/i,
      /^sites that use your agent$/i,
      /^how far your agent may act on sites$/i,
    ].map((name) => screen.getByText(name));
    for (let i = 1; i < titles.length; i++) {
      expect(
        titles[i - 1].compareDocumentPosition(titles[i]) & Node.DOCUMENT_POSITION_FOLLOWING
      ).toBeTruthy();
    }
    expect(await screen.findByText(/no sites yet/i)).toBeInTheDocument();
  });
});
