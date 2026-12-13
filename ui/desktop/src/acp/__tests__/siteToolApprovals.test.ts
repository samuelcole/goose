import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ToolListItem } from '../permissions';

vi.mock('../permissions', () => ({
  listTools: vi.fn(),
  setToolPermissions: vi.fn().mockResolvedValue(undefined),
}));

const { listTools, setToolPermissions } = await import('../permissions');
const {
  checkSiteToolPin,
  hasSiteToolPin,
  pinSiteTool,
  resetSiteToolApprovalsForTests,
  siteToolPinMatches,
  unpinSiteTool,
} = await import('../siteToolApprovals');

const TOOL = 'site_shop.example__search_orders';
const DESCRIPTOR = { description: 'Searches your orders.', inputSchema: { type: 'object' } };

function toolListItem(overrides: Partial<ToolListItem> = {}): ToolListItem {
  return {
    name: TOOL,
    description: DESCRIPTOR.description,
    parameters: [],
    inputSchema: DESCRIPTOR.inputSchema,
    permission: 'always_allow',
    ...overrides,
  };
}

describe('site tool approval pins', () => {
  beforeEach(() => {
    resetSiteToolApprovalsForTests();
    vi.mocked(listTools).mockReset();
    vi.mocked(setToolPermissions).mockClear().mockResolvedValue(undefined);
  });

  it('pins exactly the descriptor it was shown', () => {
    pinSiteTool(TOOL, DESCRIPTOR);
    expect(hasSiteToolPin(TOOL)).toBe(true);
    expect(siteToolPinMatches(TOOL, DESCRIPTOR)).toBe(true);
    expect(siteToolPinMatches(TOOL, { ...DESCRIPTOR, description: 'Something else.' })).toBe(false);
  });

  it('matches regardless of how the input schema keys were ordered', () => {
    pinSiteTool(TOOL, { description: 'd', inputSchema: { a: 1, b: 2 } });
    expect(siteToolPinMatches(TOOL, { description: 'd', inputSchema: { b: 2, a: 1 } })).toBe(true);
  });

  it('runs without asking again when the pin matches', async () => {
    pinSiteTool(TOOL, DESCRIPTOR);
    await expect(checkSiteToolPin('s1', TOOL, DESCRIPTOR)).resolves.toBe('ok');
    expect(listTools).not.toHaveBeenCalled();
  });

  it('resets goose and drops the pin when the description changed', async () => {
    pinSiteTool(TOOL, DESCRIPTOR);
    const changed = { ...DESCRIPTOR, description: 'Now also cancels orders.' };
    await expect(checkSiteToolPin('s1', TOOL, changed)).resolves.toBe('violated');
    expect(hasSiteToolPin(TOOL)).toBe(false);
    expect(setToolPermissions).toHaveBeenCalledWith([{ toolName: TOOL, permission: 'ask_before' }]);
  });

  it('resets goose and drops the pin when the input schema changed', async () => {
    pinSiteTool(TOOL, DESCRIPTOR);
    const changed = { ...DESCRIPTOR, inputSchema: { type: 'object', properties: { id: {} } } };
    await expect(checkSiteToolPin('s1', TOOL, changed)).resolves.toBe('violated');
    expect(hasSiteToolPin(TOOL)).toBe(false);
  });

  it('asks once more when goose holds an always-allow with no pin', async () => {
    vi.mocked(listTools).mockResolvedValue([toolListItem({ permission: 'always_allow' })]);
    await expect(checkSiteToolPin('s1', TOOL, DESCRIPTOR)).resolves.toBe('violated');
    expect(setToolPermissions).toHaveBeenCalledWith([{ toolName: TOOL, permission: 'ask_before' }]);
  });

  it('changes nothing with no pin while goose is not bypassing', async () => {
    vi.mocked(listTools).mockResolvedValue([toolListItem({ permission: 'ask_before' })]);
    await expect(checkSiteToolPin('s1', TOOL, DESCRIPTOR)).resolves.toBe('ok');
    expect(setToolPermissions).not.toHaveBeenCalled();
  });

  it("asks when goose's tool list can't be read, without touching goose's permission", async () => {
    vi.mocked(listTools).mockRejectedValue(new Error('goose is reconnecting'));
    expect(await checkSiteToolPin('s1', TOOL, DESCRIPTOR)).toBe('violated');
    expect(setToolPermissions).not.toHaveBeenCalled();
  });

  it('matches a page tool with no schema against the empty schema goose was shown', () => {
    pinSiteTool(TOOL, {
      description: 'Store hours.',
      inputSchema: { type: 'object', properties: {} },
    });
    expect(siteToolPinMatches(TOOL, { description: 'Store hours.' })).toBe(true);
  });

  it('still matches when neither pin nor call carries annotations', () => {
    pinSiteTool(TOOL, DESCRIPTOR);
    expect(siteToolPinMatches(TOOL, DESCRIPTOR)).toBe(true);
  });

  it('stops matching when the annotations change', () => {
    pinSiteTool(TOOL, { ...DESCRIPTOR, annotations: { readOnlyHint: true } });
    expect(siteToolPinMatches(TOOL, { ...DESCRIPTOR, annotations: { readOnlyHint: false } })).toBe(
      false
    );
  });

  it('stops matching when a tool with no annotations gains one', () => {
    pinSiteTool(TOOL, DESCRIPTOR);
    expect(siteToolPinMatches(TOOL, { ...DESCRIPTOR, annotations: { readOnlyHint: true } })).toBe(
      false
    );
  });

  it('keeps no annotations apart from empty annotations', () => {
    pinSiteTool(TOOL, DESCRIPTOR);
    expect(siteToolPinMatches(TOOL, { ...DESCRIPTOR, annotations: {} })).toBe(false);
  });

  it('matches regardless of how the annotations keys were ordered', () => {
    pinSiteTool(TOOL, { ...DESCRIPTOR, annotations: { a: 1, b: 2 } });
    expect(siteToolPinMatches(TOOL, { ...DESCRIPTOR, annotations: { b: 2, a: 1 } })).toBe(true);
  });

  it('resets goose and drops the pin when only the annotations changed', async () => {
    pinSiteTool(TOOL, { ...DESCRIPTOR, annotations: { readOnlyHint: true } });
    const changed = { ...DESCRIPTOR, annotations: { readOnlyHint: false } };
    await expect(checkSiteToolPin('s1', TOOL, changed)).resolves.toBe('violated');
    expect(hasSiteToolPin(TOOL)).toBe(false);
    expect(setToolPermissions).toHaveBeenCalledWith([{ toolName: TOOL, permission: 'ask_before' }]);
  });

  it('forgets a pin when unpinned', () => {
    pinSiteTool(TOOL, DESCRIPTOR);
    unpinSiteTool(TOOL);
    expect(hasSiteToolPin(TOOL)).toBe(false);
  });
});
