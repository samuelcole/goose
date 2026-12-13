import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { IntlTestWrapper } from '../../i18n/test-utils';
import { CostTracker } from './CostTracker';

vi.mock('../../utils/canonical', () => ({
  fetchCanonicalModelInfo: async () => ({
    provider: 'openai',
    model: 'gpt-6.3-astra',
    inputTokenCost: 8,
    outputTokenCost: 40,
    currency: '$',
  }),
}));

class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}

beforeAll(() => {
  vi.stubGlobal('ResizeObserver', ResizeObserverStub);
  vi.mocked(window.electron.getSetting).mockImplementation(async () => true);
});

afterAll(() => {
  vi.unstubAllGlobals();
});

describe('CostTracker', () => {
  it('shows tokens, not a charge, for a chat on a subscription, with the API-price figure in the tooltip', async () => {
    const user = userEvent.setup();
    render(
      <CostTracker
        inputTokens={3_320_737}
        outputTokens={8_273}
        accumulatedCost={23.963824}
        model="gpt-6.3-astra"
        provider="chatgpt_codex"
      />,
      { wrapper: IntlTestWrapper }
    );

    const total = await screen.findByText('3,320,737↑ 8,273↓');
    expect(screen.queryByText(/\$23/)).not.toBeInTheDocument();

    await user.hover(total);
    expect(
      within(await screen.findByRole('tooltip')).getByText(
        'Included in your ChatGPT plan, which has usage limits. At API prices this chat would cost about $23.96.'
      )
    ).toBeInTheDocument();
  });

  it('shows the session cost for a metered provider', async () => {
    render(
      <CostTracker
        inputTokens={1000}
        outputTokens={100}
        accumulatedCost={0.5}
        model="gpt-6.3-astra"
        provider="openai"
      />,
      { wrapper: IntlTestWrapper }
    );

    expect(await screen.findByText('$0.50')).toBeInTheDocument();
  });
});
