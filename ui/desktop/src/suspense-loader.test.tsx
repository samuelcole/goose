import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import SuspenseLoader from './suspense-loader';

vi.mock('./components/GooseLogo', () => ({ default: () => <div data-testid="goose-logo" /> }));

describe('SuspenseLoader', () => {
  it("shows the skink while the app starts, not goose's logo", () => {
    render(<SuspenseLoader />);

    expect(screen.queryByTestId('goose-logo')).toBeNull();
    expect(screen.getByTestId('skink-logo')).toBeInTheDocument();
  });
});
