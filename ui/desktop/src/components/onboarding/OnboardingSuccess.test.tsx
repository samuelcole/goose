import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import OnboardingSuccess from './OnboardingSuccess';
import { IntlTestWrapper } from '../../i18n/test-utils';

describe('OnboardingSuccess', () => {
  it('finishes with telemetry off and never offers to share usage data', async () => {
    const onFinish = vi.fn();
    render(<OnboardingSuccess providerName="Ollama" onFinish={onFinish} />, {
      wrapper: IntlTestWrapper,
    });

    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    expect(screen.queryByText(/goose/i)).not.toBeInTheDocument();

    await userEvent.setup().click(screen.getByRole('button', { name: 'Get Started' }));
    expect(onFinish).toHaveBeenCalledWith(false);
  });
});
