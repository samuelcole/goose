import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ToolListItem } from '../../../acp/permissions';

vi.mock('../../../acp/permissionRequests', () => ({ isPinnableSiteToolName: vi.fn() }));
vi.mock('../../../acp/siteToolApprovals', () => ({ pinSiteTool: vi.fn(), unpinSiteTool: vi.fn() }));

const { isPinnableSiteToolName } = await import('../../../acp/permissionRequests');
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
  });

  it('pins the tool as this dialog showed it when the user saves Always allow', () => {
    applySiteToolApprovalChanges(
      's1',
      [TOOL],
      [{ toolName: TOOL.name, permission: 'always_allow' }]
    );
    expect(pinSiteTool).toHaveBeenCalledWith(TOOL.name, TOOL);
    expect(unpinSiteTool).not.toHaveBeenCalled();
  });

  it('drops the pin when the user saves anything else', () => {
    applySiteToolApprovalChanges('s1', [TOOL], [{ toolName: TOOL.name, permission: 'ask_before' }]);
    expect(unpinSiteTool).toHaveBeenCalledWith(TOOL.name);
    expect(pinSiteTool).not.toHaveBeenCalled();
  });

  it('leaves a tool that is not a site tool alone', () => {
    vi.mocked(isPinnableSiteToolName).mockReturnValue(false);
    applySiteToolApprovalChanges(
      's1',
      [TOOL],
      [{ toolName: TOOL.name, permission: 'always_allow' }]
    );
    expect(pinSiteTool).not.toHaveBeenCalled();
    expect(unpinSiteTool).not.toHaveBeenCalled();
  });
});
