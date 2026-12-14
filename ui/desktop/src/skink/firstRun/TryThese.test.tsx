import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { IntlTestWrapper } from '../../i18n/test-utils';
import TryThese from './TryThese';

describe('TryThese', () => {
  it('offers Tale and a few everyday tasks, each one click away', async () => {
    const onPick = vi.fn();
    render(<TryThese onPick={onPick} />, { wrapper: IntlTestWrapper });

    expect(screen.getByRole('heading', { name: 'Try these' })).toBeInTheDocument();
    const prompts = screen.getAllByRole('button');
    expect(prompts.length).toBeGreaterThanOrEqual(3);
    expect(prompts.length).toBeLessThanOrEqual(4);

    const tale = screen.getByRole('button', { name: /tale\.fyi/ });
    await userEvent.setup({ delay: null }).click(tale);
    expect(onPick).toHaveBeenCalledWith(tale.textContent);
  });
});
