// App-wide state for listening to a meeting (SKK-166), shared by every
// window view so the indicator and notes survive moving between chats.

import { getInitialWorkingDir } from '../../utils/workingDir';
import { createMeetingController } from './meetingController';
import { openSolstoneJournal } from './solstoneJournal';
import type { Intervention, RecalledMemory } from './types';

export interface NoteSource {
  title: string;
  lines?: [number, number];
  at: string;
}

export interface MeetingNote {
  id: string;
  kind: Intervention['kind'];
  meeting: string;
  note: string;
  sources: NoteSource[];
}

export interface MeetingSnapshot {
  phase: 'idle' | 'connecting' | 'listening' | 'stopping' | 'error';
  title?: string;
  since?: string;
  error?: string;
  /** Set when the journal said why it couldn't connect (solstoneJournal.ts). */
  errorReason?: 'pairing' | 'unreachable';
  notes: MeetingNote[];
}

interface MeetingBridge {
  memory: {
    recallForTurn: (sessionId: string, text: string) => Promise<RecalledMemory[]>;
    retainConversation: (
      at: string,
      conversation: { id: string; title: string; lines: [number, number] },
      text: string
    ) => Promise<void>;
  };
  ambient: { complete: (task: 'judge' | 'reflect', prompt: string) => Promise<string> };
}

function bridge(): MeetingBridge {
  return (window as unknown as { electron: MeetingBridge }).electron;
}

function sourceOf(memory: RecalledMemory): NoteSource {
  const provenance = memory.provenance;
  const conversation = provenance?.conversation;
  if (conversation) {
    return { title: conversation.title, lines: conversation.lines, at: provenance.at };
  }
  return {
    title: provenance?.source === 'user_turn' ? 'A chat' : 'Memory',
    at: provenance?.at ?? '',
  };
}

function defaultTitle(at: Date): string {
  return `Meeting at ${at.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`;
}

export function createMeetingStore({ pollMs = 20_000 }: { pollMs?: number } = {}) {
  let snapshot: MeetingSnapshot = { phase: 'idle', notes: [] };
  const listeners = new Set<() => void>();
  let timer: ReturnType<typeof setInterval> | null = null;
  let nextNote = 0;

  function set(next: Partial<MeetingSnapshot>) {
    snapshot = { ...snapshot, ...next };
    listeners.forEach((listener) => listener());
  }

  const controller = createMeetingController({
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
            kind: intervention.kind,
            meeting,
            note: intervention.note,
            sources: intervention.sources.map((s) => sourceOf(s.memory)),
          },
        ],
      }),
  });

  return {
    get: () => snapshot,
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    async start(title?: string): Promise<void> {
      if (snapshot.phase !== 'idle' && snapshot.phase !== 'error') return;
      set({ phase: 'connecting', error: undefined, errorReason: undefined });
      try {
        await controller.start(title?.trim() || defaultTitle(new Date()));
      } catch (error) {
        const reason = (error as { reason?: unknown } | null)?.reason;
        set({
          phase: 'error',
          error: error instanceof Error ? error.message : String(error),
          errorReason: reason === 'pairing' || reason === 'unreachable' ? reason : undefined,
        });
        return;
      }
      const state = controller.state();
      set({ phase: 'listening', title: state.title, since: state.since });
      timer = setInterval(() => void controller.poll(), pollMs);
    },

    async stop(): Promise<void> {
      if (snapshot.phase !== 'listening') return;
      if (timer) clearInterval(timer);
      timer = null;
      set({ phase: 'stopping' });
      await controller.stop();
      set({ phase: 'idle', title: undefined, since: undefined });
    },

    dismiss(id: string): void {
      set({ notes: snapshot.notes.filter((n) => n.id !== id) });
    },
  };
}

export const meetingStore = createMeetingStore();
