import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { IntlTestWrapper } from '../../i18n/test-utils';
import { SKINK_FEEDBACK_EMAIL } from '../../skink/feedback';

const diagnostics = vi.hoisted(() => ({ getDiagnosticsReport: vi.fn() }));
vi.mock('../../acp/diagnostics', () => diagnostics);

import { DiagnosticsModal } from './Diagnostics';

beforeEach(() => {
  vi.clearAllMocks();
  diagnostics.getDiagnosticsReport.mockResolvedValue({
    system: {
      os: 'macos',
      os_version: '26.1',
      architecture: 'aarch64',
      app_version: '1.61.0-nightly.1',
      provider: 'chatgpt_codex',
      model: 'gpt-6.2-sol',
      enabled_extensions: ['pages'],
    },
  });
});

describe('DiagnosticsModal', () => {
  it("emails a bug report to Skink's maintainer with the system details, not to goose's GitHub", async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    const onClose = vi.fn();
    render(<DiagnosticsModal isOpen onClose={onClose} sessionId="s1" />, {
      wrapper: IntlTestWrapper,
    });

    expect(screen.queryByText(/GitHub/)).toBeNull();
    await userEvent.setup({ delay: null }).click(screen.getByRole('button', { name: /Email/ }));

    await waitFor(() => expect(open).toHaveBeenCalledTimes(1));
    const url = new URL(open.mock.calls[0][0] as string);
    expect(url.protocol).toBe('mailto:');
    expect(url.pathname).toBe(SKINK_FEEDBACK_EMAIL);
    const body = decodeURIComponent(url.search);
    expect(body).toContain('1.61.0-nightly.1');
    expect(body).toContain('chatgpt_codex - gpt-6.2-sol');
    expect(body).not.toContain('github.com');
    expect(body).not.toContain('goose-docs.ai');
    expect(onClose).toHaveBeenCalled();
  });
});
