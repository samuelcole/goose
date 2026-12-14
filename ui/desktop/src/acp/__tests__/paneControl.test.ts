import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  agentMayDrivePane,
  canHandPaneBack,
  endAgentTurnOnPane,
  letAgentDrivePane,
  paneRefusalText,
  resetPaneControlForTests,
  subscribeToPaneControl,
  takePaneFromAgent,
} from '../paneControl';

const scroll = { kind: 'scroll' as const, url: 'https://shop.example/', at: Date.now() };

describe('the switch for whether the agent may drive the web pane', () => {
  beforeEach(() => resetPaneControlForTests());

  it('is off until something turns it on', () => {
    expect(agentMayDrivePane('s1')).toBe(false);
    const text = paneRefusalText('s1', 'webpane_open');
    expect(text).toContain('webpane_open');
    expect(text).toMatch(/turn the user started/i);
    expect(text).toMatch(/webpane_read|webpane_snapshot/);
    expect(text).not.toMatch(/the user (scrolled|clicked|typed)/i);
  });

  it.each(['turn', 'steer', 'approval', 'handBack'] as const)('turns on for a %s', (why) => {
    letAgentDrivePane('s1', 'turn');
    endAgentTurnOnPane('s1');
    letAgentDrivePane('s1', 'turn');
    takePaneFromAgent('s1', scroll);
    letAgentDrivePane('s1', why);
    expect(agentMayDrivePane('s1')).toBe(true);
    expect(paneRefusalText('s1', 'webpane_open')).toBeNull();
  });

  it('turns off when the user takes the pane, and the refusal says what they did', () => {
    letAgentDrivePane('s1', 'turn');
    takePaneFromAgent('s1', scroll);
    expect(agentMayDrivePane('s1')).toBe(false);
    expect(paneRefusalText('s1', 'webpane_open')).toMatch(/the user scrolled/i);
  });

  it('turns off when the turn ends, and forgets what the user did in it', () => {
    letAgentDrivePane('s1', 'turn');
    takePaneFromAgent('s1', scroll);
    letAgentDrivePane('s1', 'turn');
    endAgentTurnOnPane('s1');
    expect(agentMayDrivePane('s1')).toBe(false);
    expect(paneRefusalText('s1', 'webpane_open')).toMatch(/turn the user started/i);
  });

  it('keeps each chat to itself', () => {
    letAgentDrivePane('s1', 'turn');
    expect(agentMayDrivePane('s2')).toBe(false);
  });

  it('tells subscribers each time it changes', () => {
    const listener = vi.fn();
    const unsubscribe = subscribeToPaneControl(listener);
    letAgentDrivePane('s1', 'turn');
    takePaneFromAgent('s1', scroll);
    endAgentTurnOnPane('s1');
    expect(listener).toHaveBeenCalledTimes(3);
    unsubscribe();
  });

  it.each(['steer', 'approval', 'handBack'] as const)(
    "doesn't turn on for a %s outside a turn the user started",
    (why) => {
      letAgentDrivePane('s1', why);
      expect(agentMayDrivePane('s1')).toBe(false);
      letAgentDrivePane('s1', 'turn');
      endAgentTurnOnPane('s1');
      letAgentDrivePane('s1', why);
      expect(agentMayDrivePane('s1')).toBe(false);
    }
  );

  it('offers the hand-back only after the user took the pane in a turn they started', () => {
    expect(canHandPaneBack('s1')).toBe(false);
    letAgentDrivePane('s1', 'turn');
    expect(canHandPaneBack('s1')).toBe(false);
    takePaneFromAgent('s1', scroll);
    expect(canHandPaneBack('s1')).toBe(true);
    letAgentDrivePane('s1', 'handBack');
    expect(canHandPaneBack('s1')).toBe(false);
    takePaneFromAgent('s1', scroll);
    endAgentTurnOnPane('s1');
    expect(canHandPaneBack('s1')).toBe(false);
  });

  it("doesn't offer it when the user used the pane between turns", () => {
    takePaneFromAgent('s1', scroll);
    expect(canHandPaneBack('s1')).toBe(false);
  });

  it('only offers ways back that the user has, outside a turn they started', () => {
    takePaneFromAgent('s1', scroll);
    const text = paneRefusalText('s1', 'webpane_open');
    expect(text).not.toMatch(/hand it back|say yes/i);
    expect(text).toMatch(/until they send their next message/);
  });

  it('tells the agent the user can hand the pane back', () => {
    letAgentDrivePane('s1', 'turn');
    takePaneFromAgent('s1', scroll);
    expect(paneRefusalText('s1', 'webpane_open')).toMatch(/hand it back/i);
  });
});
