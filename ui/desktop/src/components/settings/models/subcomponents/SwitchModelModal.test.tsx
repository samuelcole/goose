import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { IntlTestWrapper } from '../../../../i18n/test-utils';

vi.mock('../../../../acp/providers', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../acp/providers')>()),
  acpListProviderDetails: vi.fn().mockResolvedValue([]),
  acpReadThinkingEffort: vi.fn().mockResolvedValue(null),
  acpSaveThinkingEffort: vi.fn(),
}));
vi.mock('../../../ModelAndProviderContext', () => ({
  useModelAndProvider: () => ({
    changeModel: vi.fn(),
    currentModel: 'm',
    currentProvider: 'anthropic',
  }),
}));
const savedOtari = vi.hoisted(() => ({ saved: null as unknown }));
vi.mock('../../../../skink/otari/useSavedOtari', () => ({
  useSavedOtari: () => ({ saved: savedOtari.saved, listable: () => true, forget: () => {} }),
}));

import { SwitchModelModal } from './SwitchModelModal';

function renderModal() {
  render(<SwitchModelModal sessionId={null} onClose={vi.fn()} setView={vi.fn()} />, {
    wrapper: IntlTestWrapper,
  });
}

beforeEach(() => {
  savedOtari.saved = null;
});

describe('SwitchModelModal', () => {
  it('says web searches go to Keenable when Otari is not connected', async () => {
    renderModal();

    await waitFor(() =>
      expect(screen.getByText('Web searches go to Keenable, a search service.')).toBeInTheDocument()
    );
  });

  it('says web searches go to Otari when Otari is connected', async () => {
    savedOtari.saved = { provider: {} };
    renderModal();

    await waitFor(() => expect(screen.getByText('Web searches go to Otari.')).toBeInTheDocument());
    expect(screen.queryByText(/go to Keenable/)).not.toBeInTheDocument();
  });
});
