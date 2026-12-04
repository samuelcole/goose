import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import GooseWatermark from './GooseWatermark';

const developerModeState = vi.hoisted(() => ({ enabled: false }));

vi.mock('../skink/developerMode', () => ({
  useDeveloperMode: () => ({ enabled: developerModeState.enabled, setEnabled: vi.fn() }),
}));

describe('GooseWatermark', () => {
  it('is hidden when Developer mode is off', () => {
    developerModeState.enabled = false;
    render(<GooseWatermark />);

    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    expect(screen.queryByText('goose')).not.toBeInTheDocument();
  });

  it('links to goose docs when Developer mode is on', () => {
    developerModeState.enabled = true;
    render(<GooseWatermark />);

    expect(screen.getByRole('link')).toHaveAttribute('href', 'https://goose-docs.ai');
    expect(screen.getByText('goose')).toBeInTheDocument();
  });
});
