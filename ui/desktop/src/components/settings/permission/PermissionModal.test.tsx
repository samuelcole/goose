import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ToolListItem } from '../../../acp/permissions';

vi.mock('../../../acp/permissionRequests', () => ({
  isPinnableSiteToolName: vi.fn(),
  annotationsForPinnableTool: vi.fn(),
}));
vi.mock('../../../acp/siteToolApprovals', () => ({ pinSiteTool: vi.fn(), unpinSiteTool: vi.fn() }));

const { isPinnableSiteToolName, annotationsForPinnableTool } =
  await import('../../../acp/permissionRequests');
const { pinSiteTool, unpinSiteTool } = await import('../../../acp/siteToolApprovals');
const { applySiteToolApprovalChanges } = await import('./PermissionModal');

const TOOL: ToolListItem = {
  name: 'site_shop.example__search',
  description: 'Searches the shop.',
  parameters: [],
  inputSchema: { type: 'object' },
};

describe('saving tool permissions in Settings', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(isPinnableSiteToolName).mockReturnValue(true);
    vi.mocked(annotationsForPinnableTool).mockResolvedValue(undefined);
  });

  it('pins the tool as this dialog showed it, with its current annotations, when the user saves Always allow', async () => {
    vi.mocked(annotationsForPinnableTool).mockResolvedValue({ readOnlyHint: true });

    await applySiteToolApprovalChanges(
      's1',
      [TOOL],
      [{ toolName: TOOL.name, permission: 'always_allow' }]
    );

    expect(annotationsForPinnableTool).toHaveBeenCalledWith('s1', TOOL.name);
    expect(pinSiteTool).toHaveBeenCalledWith(TOOL.name, {
      description: TOOL.description,
      inputSchema: TOOL.inputSchema,
      annotations: { readOnlyHint: true },
    });
    expect(unpinSiteTool).not.toHaveBeenCalled();
  });

  it('pins a tool with no annotations when it has none', async () => {
    await applySiteToolApprovalChanges(
      's1',
      [TOOL],
      [{ toolName: TOOL.name, permission: 'always_allow' }]
    );

    expect(pinSiteTool).toHaveBeenCalledWith(TOOL.name, {
      description: TOOL.description,
      inputSchema: TOOL.inputSchema,
      annotations: undefined,
    });
  });

  it('drops the pin when the user saves anything else', async () => {
    await applySiteToolApprovalChanges(
      's1',
      [TOOL],
      [{ toolName: TOOL.name, permission: 'ask_before' }]
    );
    expect(unpinSiteTool).toHaveBeenCalledWith(TOOL.name);
    expect(pinSiteTool).not.toHaveBeenCalled();
    expect(annotationsForPinnableTool).not.toHaveBeenCalled();
  });

  it('leaves a tool that is not a site tool alone', async () => {
    vi.mocked(isPinnableSiteToolName).mockReturnValue(false);
    await applySiteToolApprovalChanges(
      's1',
      [TOOL],
      [{ toolName: TOOL.name, permission: 'always_allow' }]
    );
    expect(pinSiteTool).not.toHaveBeenCalled();
    expect(unpinSiteTool).not.toHaveBeenCalled();
    expect(annotationsForPinnableTool).not.toHaveBeenCalled();
  });
});
