import { beforeEach, describe, expect, it } from 'vitest';
import {
  endPointNudge,
  endPointTurn,
  nudgeRefusal,
  startPointNudge,
  notePaneTool,
  pointNudgeBlocks,
  pointNudgeNeeded,
  resetPointNudgeForTests,
  startPointTurn,
} from '../pointNudge';

const S = 's1';

describe('noticing a turn that read a page and never pointed', () => {
  beforeEach(() => {
    resetPointNudgeForTests();
    startPointTurn(S);
  });

  it('needs a nudge after a read with no point after it', () => {
    for (const read of [
      'webpane_read',
      'webpane_snapshot',
      'webpane_tool_run',
      'webpane_tool_result',
      'webpane_guide_read',
    ]) {
      resetPointNudgeForTests();
      startPointTurn(S);
      notePaneTool(S, read, true);
      expect(pointNudgeNeeded(S), read).toBe(true);
    }
  });

  it('needs none after a point, or an open that showed its passage', () => {
    notePaneTool(S, 'webpane_read', true);
    notePaneTool(S, 'webpane_point', true);
    expect(pointNudgeNeeded(S)).toBe(false);

    notePaneTool(S, 'webpane_read', true);
    notePaneTool(S, 'webpane_open', true);
    expect(pointNudgeNeeded(S)).toBe(false);
  });

  it('needs one again when the page is read after the point', () => {
    notePaneTool(S, 'webpane_point', true);
    notePaneTool(S, 'webpane_read', true);
    expect(pointNudgeNeeded(S)).toBe(true);
  });

  it("doesn't count failed reads or failed points", () => {
    notePaneTool(S, 'webpane_read', false);
    expect(pointNudgeNeeded(S)).toBe(false);
    notePaneTool(S, 'webpane_read', true);
    notePaneTool(S, 'webpane_point', false);
    expect(pointNudgeNeeded(S)).toBe(true);
  });

  it('needs none when a page was only opened, or nothing was read', () => {
    notePaneTool(S, 'webpane_open', true);
    expect(pointNudgeNeeded(S)).toBe(false);
  });

  it('opening another page after reading moves on from what was read', () => {
    notePaneTool(S, 'webpane_read', true);
    notePaneTool(S, 'webpane_open', true);
    expect(pointNudgeNeeded(S)).toBe(false);
  });

  it('records nothing outside a turn the user started', () => {
    endPointTurn(S);
    notePaneTool(S, 'webpane_read', true);
    expect(pointNudgeNeeded(S)).toBe(false);
  });

  it('asks for webpane_point with a passage, and to say nothing more', () => {
    const blocks = pointNudgeBlocks();
    const text = JSON.stringify(blocks);
    expect(text).toMatch(/webpane_point/);
    expect(text).toMatch(/passage|quote/i);
    expect(text).toMatch(/don't repeat/i);
  });

  it('lets the nudge only point: no opening, acting, closing or running tools on the pane', () => {
    startPointNudge(S);
    expect(nudgeRefusal(S, 'webpane_point')).toBeNull();
    expect(nudgeRefusal(S, 'webpane_read')).toBeNull();
    expect(nudgeRefusal(S, 'webpane_snapshot')).toBeNull();
    for (const name of [
      'webpane_open',
      'webpane_act',
      'webpane_close',
      'webpane_tool_run',
      'set_site_level',
      'webpane_tool_save',
      'webpane_map_save',
      'shop_example__add_to_cart',
    ]) {
      expect(nudgeRefusal(S, name)).toMatch(/only point/);
    }
    endPointNudge(S);
    expect(nudgeRefusal(S, 'webpane_open')).toBeNull();
  });
});
