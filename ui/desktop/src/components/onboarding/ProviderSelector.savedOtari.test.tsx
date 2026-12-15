import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { IntlTestWrapper } from '../../i18n/test-utils';

vi.mock('../../acp/providers', () => ({
  acpListSetupProviderDetails: vi.fn(() => new Promise(() => {})),
  acpListCatalogProviderDetails: vi.fn(() => new Promise(() => {})),
  acpGetProviderDetails: vi.fn(),
  acpCreateCustomProviderFromRequest: vi.fn(),
  acpAuthenticateProvider: vi.fn(),
}));
vi.mock('../../contexts/FeaturesContext', () => ({
  useFeatures: () => ({ localInference: false, isLoading: false }),
}));

import ProviderSelector from './ProviderSelector';

afterEach(() => vi.restoreAllMocks());

describe('ProviderSelector with the real saved-Otari lookup', () => {
  it('settles while the provider list is still loading', async () => {
    const errors = vi.spyOn(console, 'error');
    render(<ProviderSelector onConfigured={vi.fn()} />, { wrapper: IntlTestWrapper });

    await screen.findByRole('button', { name: /Your account/ });
    await new Promise((resolve) => setTimeout(resolve, 300));
    const loops = errors.mock.calls.filter((args) =>
      String(args[0]).includes('Maximum update depth')
    );
    expect(loops).toHaveLength(0);
  });
});
