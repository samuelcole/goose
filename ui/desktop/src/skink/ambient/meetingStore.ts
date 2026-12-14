// App-wide state for following the user's conversations (SKK-166), shared
// by every window view so the indicator and notes survive moving between
// chats. The switch is a setting, so it stays on across restarts until the
// user pauses it.

import { getInitialWorkingDir } from '../../utils/workingDir';
import { createMeetingController, summaryFrom, summaryMemory } from './meetingController';
import { openSolstoneJournal } from './solstoneJournal';
import type { Intervention, RecalledMemory } from './types';

export interface NoteSource {
  title: string;
  lines?: [number, number];
  at: string;
  /** The conversation the memory came from, if it came from one. */
  conversationId?: string;
  /** What the memory says. */
  content?: string;
}

export interface MeetingNote {
  id: string;
  /** When the note came up. */
  at: string;
  kind: Intervention['kind'];
  meeting: string;
  note: string;
  sources: NoteSource[];
}

export interface MeetingSnapshot {
  phase: 'off' | 'connecting' | 'listening' | 'pausing' | 'error';
  /** The conversation going on now, if Skink hears one. */
  conversation?: string;
  error?: string;
  /** Set when the journal said why it couldn't connect (solstoneJournal.ts). */
  errorReason?: 'pairing' | 'unreachable';
  notes: MeetingNote[];
}

const SETTING = 'skinkFollowConversations';
const RESUME_FROM = 'skinkFollowFrom';
/** How far back a restart may pick up from, after the app was closed a while. */
const MAX_CATCH_UP_MS = 2 * 60 * 60_000;

interface MeetingBridge {
  getSetting: {
    (key: typeof SETTING): Promise<boolean | undefined>;
    (key: typeof RESUME_FROM): Promise<string | undefined>;
  };
  setSetting: {
    (key: typeof SETTING, value: boolean): Promise<void>;
    (key: typeof RESUME_FROM, value: string | undefined): Promise<void>;
  };
  memory: {
    recallForTurn: (sessionId: string, text: string) => Promise<RecalledMemory[]>;
    retainConversation: (
      at: string,
      conversation: { id: string; title: string; lines: [number, number] },
      text: string
    ) => Promise<void>;
  };
  ambient: {
    complete: (task: 'judge' | 'reflect' | 'summarize', prompt: string) => Promise<string>;
  };
}

function bridge(): MeetingBridge {
  return (window as unknown as { electron: MeetingBridge }).electron;
}

function sourceOf(memory: RecalledMemory): NoteSource {
  const provenance = memory.provenance;
  const conversation = provenance?.conversation;
  if (conversation) {
    return {
      title: conversation.title,
      lines: conversation.lines,
      at: provenance.at,
      conversationId: conversation.id,
      content: memory.content,
    };
  }
  return {
    title: provenance?.source === 'user_turn' ? 'A chat' : 'Memory',
    at: provenance?.at ?? '',
    content: memory.content,
  };
}

export function createMeetingStore({ pollMs = 20_000 }: { pollMs?: number } = {}) {
  let snapshot: MeetingSnapshot = { phase: 'off', notes: [] };
  let resumed: Promise<void> | null = null;
  const listeners = new Set<() => void>();
  let timer: ReturnType<typeof setInterval> | null = null;
  let nextNote = 0;

  function set(next: Partial<MeetingSnapshot>) {
    snapshot = { ...snapshot, ...next };
    listeners.forEach((listener) => listener());
  }

  const summaries = new Map<string, string>();
  const writing = new Map<string, Promise<string | undefined>>();

  const controller = createMeetingController({
    onSummary: (conversationId, summary) => summaries.set(conversationId, summary),
    openJournal: () => openSolstoneJournal(getInitialWorkingDir()),
    recall: (query) => bridge().memory.recallForTurn('ambient-meeting', query),
    complete: (task, prompt) => bridge().ambient.complete(task, prompt),
    retainConversation: (at, conversation, text) =>
      bridge().memory.retainConversation(at, conversation, text),
    onNote: (intervention, meeting) =>
      set({
        notes: [
          ...snapshot.notes,
          {
            id: `note-${nextNote++}`,
            at: new Date().toISOString(),
            kind: intervention.kind,
            meeting,
            note: intervention.note,
            sources: intervention.sources.map((s) => sourceOf(s.memory)),
          },
        ],
      }),
  });

  let savedFrom: string | undefined;
  function saveResumePoint(): void {
    const from = controller.resumeFrom()?.toISOString();
    if (!from || from === savedFrom) return;
    savedFrom = from;
    void bridge().setSetting(RESUME_FROM, from);
  }

  function poll(): void {
    void controller.poll().then(() => {
      if (snapshot.phase !== 'listening') return;
      set({ conversation: controller.state().title });
      saveResumePoint();
    });
  }

  async function resumePoint(): Promise<Date | undefined> {
    const saved = await bridge().getSetting(RESUME_FROM);
    const at = saved ? Date.parse(saved) : NaN;
    if (Number.isNaN(at)) return undefined;
    return new Date(Math.max(at, Date.now() - MAX_CATCH_UP_MS));
  }

  async function follow(since?: Date): Promise<void> {
    if (snapshot.phase !== 'off' && snapshot.phase !== 'error') return;
    set({ phase: 'connecting', error: undefined, errorReason: undefined });
    try {
      await controller.follow(since);
    } catch (error) {
      const reason = (error as { reason?: unknown } | null)?.reason;
      set({
        phase: 'error',
        error: error instanceof Error ? error.message : String(error),
        errorReason: reason === 'pairing' || reason === 'unreachable' ? reason : undefined,
      });
      return;
    }
    set({ phase: 'listening', conversation: undefined });
    timer = setInterval(poll, pollMs);
  }

  return {
    get: () => snapshot,
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    /** Turns the switch on, and follows from now (or `since`, to catch up on today). */
    async follow(since?: Date): Promise<void> {
      await bridge().setSetting(SETTING, true);
      await follow(since);
    },

    /** Follows if the user left the switch on; once per app start. */
    resume(): Promise<void> {
      resumed ??= bridge()
        .getSetting(SETTING)
        .then(async (on) => (on ? follow(await resumePoint()) : undefined));
      return resumed;
    },

    /** Turns the switch off: ends the conversation going on, if any, and stops reading. */
    async pause(): Promise<void> {
      await bridge().setSetting(SETTING, false);
      if (snapshot.phase === 'error') {
        set({ phase: 'off', error: undefined, errorReason: undefined });
        return;
      }
      if (snapshot.phase !== 'listening') return;
      if (timer) clearInterval(timer);
      timer = null;
      set({ phase: 'pausing' });
      await controller.pause();
      savedFrom = undefined;
      await bridge().setSetting(RESUME_FROM, undefined);
      set({ phase: 'off', conversation: undefined });
    },

    /** The summary of the conversation a source came from, written from the journal if it has none yet. */
    async summaryFor(source: NoteSource): Promise<string | undefined> {
      const id = source.conversationId;
      if (!id) return undefined;
      const known = summaries.get(id);
      if (known) return known;
      const query = summaryMemory(source.title, '').replace(/: $/, '');
      const recalled = await bridge()
        .memory.recallForTurn('ambient-meeting', query)
        .catch(() => []);
      for (const memory of recalled) {
        if (memory.provenance?.conversation?.id !== id) continue;
        const summary = summaryFrom(memory.content, source.title);
        if (summary) {
          summaries.set(id, summary);
          return summary;
        }
      }
      // Kept before summaries were: write one now, once, from the journal.
      let written = writing.get(id);
      if (!written) {
        written = controller
          .summarizeFromJournal({ id, title: source.title, at: source.at })
          .catch(() => undefined);
        writing.set(id, written);
        void written.then((summary) => {
          if (!summary) writing.delete(id);
        });
      }
      return written;
    },

    dismiss(id: string): void {
      set({ notes: snapshot.notes.filter((n) => n.id !== id) });
    },
  };
}

export const meetingStore = createMeetingStore();
