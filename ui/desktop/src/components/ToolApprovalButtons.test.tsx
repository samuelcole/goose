import { render, type RenderOptions, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { resolveAcpPermissionRequest } from '../acp/permissionRequests';
import { IntlTestWrapper } from '../i18n/test-utils';
import ToolApprovalButtons from './ToolApprovalButtons';

vi.mock('../acp/permissionRequests', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../acp/permissionRequests')>()),
  resolveAcpPermissionRequest: vi.fn(),
}));

const renderWithIntl = (ui: React.ReactElement, options?: RenderOptions) =>
  render(ui, { wrapper: IntlTestWrapper, ...options });

const resolveAcpPermissionRequestMock = vi.mocked(resolveAcpPermissionRequest);

describe('ToolApprovalButtons', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('marks the approval accepted when the ACP request resolves', async () => {
    resolveAcpPermissionRequestMock.mockReturnValueOnce(true);

    renderWithIntl(
      <ToolApprovalButtons
        data={{
          id: 'tool-call-approved',
          generation: 'permission-generation-1',
          toolName: 'developer__shell',
          sessionId: 'session-1',
        }}
      />
    );

    await userEvent.click(screen.getByRole('button', { name: 'Allow Once' }));

    expect(resolveAcpPermissionRequestMock).toHaveBeenCalledWith(
      'session-1',
      'tool-call-approved',
      'permission-generation-1',
      'allow_once'
    );
    expect(screen.getByText('developer__shell - Allowed once')).toBeInTheDocument();
  });

  it('shows a stale request error when ACP has no pending request', async () => {
    resolveAcpPermissionRequestMock.mockReturnValueOnce(false);

    renderWithIntl(
      <ToolApprovalButtons
        data={{
          id: 'tool-call-rerun',
          toolName: 'developer__shell',
          sessionId: 'session-1',
        }}
      />
    );

    await userEvent.click(screen.getByRole('button', { name: 'Allow Once' }));

    expect(resolveAcpPermissionRequestMock).toHaveBeenCalledWith(
      'session-1',
      'tool-call-rerun',
      undefined,
      'allow_once'
    );
    expect(screen.getByText('This approval request is no longer active.')).toBeInTheDocument();
    expect(screen.queryByText('developer__shell - Allowed once')).not.toBeInTheDocument();
  });

  it('resets the displayed decision for a new permission generation', async () => {
    resolveAcpPermissionRequestMock.mockReturnValue(true);
    const { rerender } = renderWithIntl(
      <ToolApprovalButtons
        data={{
          id: 'tool-call-reused',
          generation: 'permission-generation-a',
          toolName: 'developer__shell',
          sessionId: 'session-1',
        }}
      />
    );

    await userEvent.click(screen.getByRole('button', { name: 'Allow Once' }));
    expect(screen.getByText('developer__shell - Allowed once')).toBeInTheDocument();

    rerender(
      <ToolApprovalButtons
        data={{
          id: 'tool-call-reused',
          generation: 'permission-generation-b',
          toolName: 'developer__shell',
          sessionId: 'session-1',
        }}
      />
    );
    await userEvent.click(await screen.findByRole('button', { name: 'Allow Once' }));

    expect(resolveAcpPermissionRequestMock).toHaveBeenLastCalledWith(
      'session-1',
      'tool-call-reused',
      'permission-generation-b',
      'allow_once'
    );
  });

  it('shows every button when which options the agent offered is unknown', () => {
    renderWithIntl(
      <ToolApprovalButtons
        data={{
          id: 'tool-call-unknown-options',
          toolName: 'developer__shell',
          sessionId: 'session-1',
        }}
      />
    );

    expect(screen.getByRole('button', { name: 'Allow Once' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Always Allow' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Deny' })).toBeInTheDocument();
  });

  it("hides Always Allow when the agent's request didn't offer it", () => {
    renderWithIntl(
      <ToolApprovalButtons
        data={{
          id: 'tool-call-two-options',
          toolName: 'developer__shell',
          sessionId: 'session-1',
          offeredKinds: ['allow_once', 'reject_once'],
        }}
      />
    );

    expect(screen.getByRole('button', { name: 'Allow Once' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Deny' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Always Allow' })).not.toBeInTheDocument();
  });

  it('shows Always Allow when the agent did offer it', () => {
    renderWithIntl(
      <ToolApprovalButtons
        data={{
          id: 'tool-call-four-options',
          toolName: 'developer__shell',
          sessionId: 'session-1',
          offeredKinds: ['allow_once', 'allow_always', 'reject_once', 'reject_always'],
        }}
      />
    );

    expect(screen.getByRole('button', { name: 'Always Allow' })).toBeInTheDocument();
  });

  it("pressing Always Allow when it's hidden can't happen: clicking Deny still sends deny_once", async () => {
    resolveAcpPermissionRequestMock.mockReturnValueOnce(true);
    renderWithIntl(
      <ToolApprovalButtons
        data={{
          id: 'tool-call-deny-only',
          toolName: 'developer__shell',
          sessionId: 'session-1',
          offeredKinds: ['allow_once', 'reject_once'],
        }}
      />
    );

    await userEvent.click(screen.getByRole('button', { name: 'Deny' }));

    expect(resolveAcpPermissionRequestMock).toHaveBeenCalledWith(
      'session-1',
      'tool-call-deny-only',
      undefined,
      'deny_once'
    );
  });
});
