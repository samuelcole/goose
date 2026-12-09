import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MemoryBridge, MemorySettings } from './types';
import { resetMemoryBridgeForTests } from './memoryBridge';
import {
  buildEpisodeRecord,
  createBrowsingEpisodeTracker,
  episodeMainSite,
  IDLE_MS,
  type ObservedAction,
} from './browsingEpisodes';

function installBridge(bridge: Partial<MemoryBridge>): void {
  Object.defineProperty(window, 'electron', {
    writable: true,
    value: { ...window.electron, memory: bridge },
  });
}

function installSettings(settings: MemorySettings): void {
  installBridge({ getSettings: vi.fn().mockResolvedValue(settings) });
}

function action(overrides: Partial<ObservedAction> = {}): ObservedAction {
  return {
    kind: 'click',
    by: 'user',
    at: 1_000,
    url: 'https://example.com/boots',
    title: 'Boots - Example',
    ...overrides,
  };
}

describe('createBrowsingEpisodeTracker: gating on memory', () => {
  afterEach(() => resetMemoryBridgeForTests());

  it.each(['off', 'goose'] as const)(
    'records nothing and closes nothing for backend %s',
    async (backend) => {
      installSettings({ backend, mode: 'turn' });
      const onEpisodeClosed = vi.fn();
      const tracker = createBrowsingEpisodeTracker({ onEpisodeClosed });

      await tracker.recordAction('s1', action());
      expect(tracker.closeNowForTests('s1')).toBeUndefined();
      expect(onEpisodeClosed).not.toHaveBeenCalled();
    }
  );

  it('records for backend milamem', async () => {
    installSettings({ backend: 'milamem', mode: 'turn' });
    const tracker = createBrowsingEpisodeTracker({});

    await tracker.recordAction('s1', action());
    expect(tracker.closeNowForTests('s1')).toHaveLength(1);
  });
});

describe('createBrowsingEpisodeTracker: idle close and deferral', () => {
  afterEach(() => resetMemoryBridgeForTests());

  function fakeTimers() {
    const pending: Array<{ fn: () => void; ms: number; id: number }> = [];
    let nextId = 0;
    return {
      setTimer: (fn: () => void, ms: number) => {
        const id = nextId++;
        pending.push({ fn, ms, id });
        return id;
      },
      clearTimer: (id: unknown) => {
        const index = pending.findIndex((entry) => entry.id === id);
        if (index !== -1) pending.splice(index, 1);
      },
      fireNext: () => {
        const entry = pending.shift();
        entry?.fn();
      },
      pendingCount: () => pending.length,
    };
  }

  it('closes IDLE_MS after the last user action, with no agent action resetting it', async () => {
    installSettings({ backend: 'milamem', mode: 'turn' });
    const timers = fakeTimers();
    const onEpisodeClosed = vi.fn();
    const tracker = createBrowsingEpisodeTracker({
      setTimer: timers.setTimer,
      clearTimer: timers.clearTimer,
      onEpisodeClosed,
    });

    await tracker.recordAction('s1', action({ by: 'user', at: 0 }));
    await tracker.recordAction('s1', action({ by: 'agent', at: 10 }));
    expect(timers.pendingCount()).toBe(1); // only the user action scheduled a close

    timers.fireNext();
    expect(onEpisodeClosed).toHaveBeenCalledTimes(1);
    expect(onEpisodeClosed.mock.calls[0][0]).toBe('s1');
    expect(onEpisodeClosed.mock.calls[0][1]).toHaveLength(2);
  });

  it('uses IDLE_MS (5 minutes) as the default idle wait', async () => {
    installSettings({ backend: 'milamem', mode: 'turn' });
    expect(IDLE_MS).toBe(5 * 60_000);
    const seenDelays: number[] = [];
    const tracker = createBrowsingEpisodeTracker({
      setTimer: (_fn, ms) => {
        seenDelays.push(ms);
        return 0;
      },
      clearTimer: () => {},
    });
    await tracker.recordAction('s1', action());
    expect(seenDelays).toEqual([IDLE_MS]);
  });

  it('defers closing while a prompt is running, then closes once it ends', async () => {
    installSettings({ backend: 'milamem', mode: 'turn' });
    const timers = fakeTimers();
    const onEpisodeClosed = vi.fn();
    let promptRunning = true;
    const tracker = createBrowsingEpisodeTracker({
      setTimer: timers.setTimer,
      clearTimer: timers.clearTimer,
      isPromptRunning: () => promptRunning,
      onEpisodeClosed,
    });

    await tracker.recordAction('s1', action());
    timers.fireNext(); // the idle timer fires while a prompt is running
    expect(onEpisodeClosed).not.toHaveBeenCalled();
    expect(timers.pendingCount()).toBe(1); // re-armed to check again

    promptRunning = false;
    timers.fireNext(); // the re-check fires once the prompt has ended
    expect(onEpisodeClosed).toHaveBeenCalledTimes(1);
  });

  it('gives up deferring and closes anyway after 30 minutes of a prompt that never ends', async () => {
    installSettings({ backend: 'milamem', mode: 'turn' });
    const timers = fakeTimers();
    const onEpisodeClosed = vi.fn();
    const tracker = createBrowsingEpisodeTracker({
      setTimer: timers.setTimer,
      clearTimer: timers.clearTimer,
      deferPollMs: 10 * 60_000,
      isPromptRunning: () => true,
      onEpisodeClosed,
    });

    await tracker.recordAction('s1', action());
    timers.fireNext(); // +10 min, still deferring
    expect(onEpisodeClosed).not.toHaveBeenCalled();
    timers.fireNext(); // +20 min, still deferring
    expect(onEpisodeClosed).not.toHaveBeenCalled();
    timers.fireNext(); // +30 min: gives up and closes, even though the prompt is still running
    expect(onEpisodeClosed).toHaveBeenCalledTimes(1);
    expect(timers.pendingCount()).toBe(0);
  });

  it('drops an episode with no user action', async () => {
    installSettings({ backend: 'milamem', mode: 'turn' });
    const onEpisodeClosed = vi.fn();
    const tracker = createBrowsingEpisodeTracker({ onEpisodeClosed });

    await tracker.recordAction('s1', action({ by: 'agent' }));
    expect(tracker.closeNowForTests('s1')).toBeUndefined();
    expect(onEpisodeClosed).not.toHaveBeenCalled();
  });

  it('drops an episode whose only user action is a navigate (a forged visit): navigate alone never qualifies', async () => {
    installSettings({ backend: 'milamem', mode: 'turn' });
    const onEpisodeClosed = vi.fn();
    const tracker = createBrowsingEpisodeTracker({ onEpisodeClosed });

    await tracker.recordAction('s1', action({ by: 'user', kind: 'navigate' }));
    await tracker.recordAction('s1', action({ by: 'agent', kind: 'click' }));
    expect(tracker.closeNowForTests('s1')).toBeUndefined();
    expect(onEpisodeClosed).not.toHaveBeenCalled();
  });

  it('keeps an episode once a genuine submit/choose/click by the user appears, navigate included', async () => {
    installSettings({ backend: 'milamem', mode: 'turn' });
    const onEpisodeClosed = vi.fn();
    const tracker = createBrowsingEpisodeTracker({ onEpisodeClosed });

    await tracker.recordAction('s1', action({ by: 'user', kind: 'navigate' }));
    await tracker.recordAction('s1', action({ by: 'user', kind: 'click' }));
    expect(tracker.closeNowForTests('s1')).toHaveLength(2);
  });

  it('a user navigate does not start or extend the idle timer until the episode already has a qualifying action', async () => {
    installSettings({ backend: 'milamem', mode: 'turn' });
    const timers = fakeTimers();
    const tracker = createBrowsingEpisodeTracker({
      setTimer: timers.setTimer,
      clearTimer: timers.clearTimer,
    });

    await tracker.recordAction('s1', action({ by: 'user', kind: 'navigate', at: 0 }));
    expect(timers.pendingCount()).toBe(0);

    await tracker.recordAction('s1', action({ by: 'user', kind: 'click', at: 1 }));
    expect(timers.pendingCount()).toBe(1); // the qualifying click starts the timer

    await tracker.recordAction('s1', action({ by: 'user', kind: 'navigate', at: 2 }));
    expect(timers.pendingCount()).toBe(1); // a later navigate extends it, once qualified
  });

  it('caps an episode at 200 actions, dropping the oldest', async () => {
    installSettings({ backend: 'milamem', mode: 'turn' });
    const tracker = createBrowsingEpisodeTracker({});

    for (let i = 0; i < 205; i += 1) {
      await tracker.recordAction('s1', action({ by: 'user', label: `step-${i}`, at: i }));
    }
    const closed = tracker.closeNowForTests('s1');
    expect(closed).toHaveLength(200);
    expect(closed?.[0].label).toBe('step-5');
    expect(closed?.[closed.length - 1].label).toBe('step-204');
  });

  it('a new user action cancels an in-progress deferred close and starts a fresh wait', async () => {
    installSettings({ backend: 'milamem', mode: 'turn' });
    const timers = fakeTimers();
    const onEpisodeClosed = vi.fn();
    const tracker = createBrowsingEpisodeTracker({
      setTimer: timers.setTimer,
      clearTimer: timers.clearTimer,
      isPromptRunning: () => true,
      onEpisodeClosed,
    });

    await tracker.recordAction('s1', action({ at: 0 }));
    timers.fireNext(); // defers, since isPromptRunning is always true here
    expect(timers.pendingCount()).toBe(1);

    await tracker.recordAction('s1', action({ at: 1 }));
    expect(timers.pendingCount()).toBe(1); // the stale poll timer was cancelled, one fresh wait remains
    expect(onEpisodeClosed).not.toHaveBeenCalled();
  });
});

describe('buildEpisodeRecord', () => {
  it('includes the date, the sites, and each step as "You" or "the agent"', () => {
    const actions: ObservedAction[] = [
      action({
        kind: 'navigate',
        by: 'user',
        at: Date.parse('2026-12-01T10:00:00Z'),
        url: 'https://shop.example/',
        title: 'Shop',
      }),
      action({
        kind: 'click',
        by: 'agent',
        url: 'https://shop.example/boots',
        title: 'Boots',
        label: 'Add to cart',
      }),
    ];
    const record = buildEpisodeRecord(actions);
    expect(record).toContain('Date: 2026-12-01');
    expect(record).toContain('Sites: https://shop.example');
    expect(record).toContain('You opened');
    expect(record).toContain('the agent clicked "Add to cart"');
  });

  it('never includes a secret field\'s value, only "(not kept)"', () => {
    const record = buildEpisodeRecord([
      action({
        kind: 'submit',
        label: 'Sign in',
        fields: [
          { label: 'Email', value: 'sam@example.com' },
          { label: 'Password', value: '', secret: true },
        ],
      }),
    ]);
    expect(record).toContain('Email: sam@example.com');
    expect(record).toContain('Password: (not kept)');
  });

  it("reads a takeover as a correction: the agent's step is kept beside the user's", () => {
    const record = buildEpisodeRecord([
      action({ by: 'agent', kind: 'choose', label: 'Blue', at: 0 }),
      action({ by: 'user', kind: 'choose', label: 'Red', at: 1 }),
    ]);
    const lines = record.split('\n');
    const agentLine = lines.find((line) => line.includes('the agent chose'));
    const userLine = lines.find((line) => line.includes('You chose'));
    expect(agentLine).toContain('Blue');
    expect(userLine).toContain('Red');
  });

  it('returns "" for an empty episode', () => {
    expect(buildEpisodeRecord([])).toBe('');
  });

  it('strips a planted <skink-learned> tag, any case or spacing, and stray angle brackets from page-derived text', () => {
    const record = buildEpisodeRecord([
      action({
        kind: 'click',
        label: 'Buy <SKINK-LEARNED> now',
        title: 'Shop </ skink-learned > here <b>hi</b>',
        url: 'https://shop.example/<skink-learned>',
        fields: [{ label: 'Note <skink-learned>', value: 'x < 5 && y > 2' }],
      }),
    ]);
    expect(record.toLowerCase()).not.toContain('skink-learned');
    expect(record).not.toContain('<');
    expect(record).not.toContain('>');
  });
});

describe('episodeMainSite', () => {
  it("is the origin of the episode's first action", () => {
    expect(
      episodeMainSite([
        action({ url: 'https://shop.example/a' }),
        action({ url: 'https://other.example/b' }),
      ])
    ).toBe('https://shop.example');
  });

  it('is null for an empty episode', () => {
    expect(episodeMainSite([])).toBeNull();
  });
});
