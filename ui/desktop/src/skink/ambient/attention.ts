// Decides when Skink has something worth saying about a conversation it is
// observing (SKK-165). Silence is the default. During the conversation, a
// segment reaches the judge only when memory recalls something relevant from
// elsewhere; after it ends, one deeper reflection may connect it to the past.
// Whatever is said cites the memories it came from, and nothing here can act.
import type {
  ConversationEvent,
  ConversationInfo,
  Intervention,
  Judge,
  Recall,
  RecalledMemory,
  Reflect,
  TranscriptLine,
} from './types';

const RECALL_QUERY_LIMIT = 1000;
const RECOLLECTION_NOTE_LIMIT = 300;
const REFLECTION_NOTE_LIMIT = 800;
const LIVE_SOURCES = new Set(['conversation', 'observed']);

export interface AttentionOptions {
  recall: Recall;
  judge: Judge;
  reflect: Reflect;
  /** Recalled memories scoring below this never reach the judge. */
  minScore: number;
  onIntervention: (intervention: Intervention) => void;
  /** Called once a conversation ends, for the app to decide what to keep. */
  onConversationEnded?: (conversation: ConversationInfo, lines: TranscriptLine[]) => Promise<void>;
}

interface ConversationState {
  lines: TranscriptLine[];
  seen: Map<string, RecalledMemory>;
  surfaced: Set<string>;
}

function memoryKey(memory: RecalledMemory): string {
  return `${memory.provenance?.at ?? ''}\u0000${memory.content}`;
}

/** Once Skink has brought up an earlier conversation, the rest of it stays
 * quiet until this one ends: one reminder of Fred's call is help, three are noise. */
function surfacedKey(memory: RecalledMemory): string {
  const source = memory.provenance?.conversation;
  return source ? `conversation\u0000${source.id}` : memoryKey(memory);
}

function query(lines: TranscriptLine[]): string {
  return lines
    .map((l) => l.text)
    .join(' ')
    .slice(-RECALL_QUERY_LIMIT);
}

function note(text: unknown, limit: number): string | undefined {
  if (typeof text !== 'string') return undefined;
  const trimmed = text.trim();
  return trimmed ? trimmed.slice(0, limit) : undefined;
}

export function createAttention(options: AttentionOptions) {
  const conversations = new Map<string, ConversationState>();

  function stateFor(conversation: ConversationInfo): ConversationState {
    let state = conversations.get(conversation.id);
    if (!state) {
      state = { lines: [], seen: new Map(), surfaced: new Set() };
      conversations.set(conversation.id, state);
    }
    return state;
  }

  async function candidatesFor(conversation: ConversationInfo, lines: TranscriptLine[]) {
    const recalled = await options.recall(query(lines)).catch(() => []);
    return recalled.filter(
      (m) =>
        m.provenance?.conversation?.id !== conversation.id &&
        (m.score === undefined || m.score >= options.minScore)
    );
  }

  async function onSegment(conversation: ConversationInfo, lines: TranscriptLine[]) {
    const state = stateFor(conversation);
    state.lines.push(...lines);
    if (lines.length === 0) return;

    const recalled = await candidatesFor(conversation, lines);
    for (const m of recalled) state.seen.set(memoryKey(m), m);
    // Mid-conversation, Skink only offers what was heard or observed elsewhere.
    // What the user confided in chat waits for the reflection afterwards.
    const candidates = recalled.filter(
      (m) => LIVE_SOURCES.has(m.provenance?.source ?? '') && !state.surfaced.has(surfacedKey(m))
    );
    if (candidates.length === 0) return;

    const verdict = await options
      .judge({ conversation, lines, candidates })
      .catch(() => ({ action: 'none' as const }));
    if (verdict.action !== 'surface') return;
    const memory = candidates[verdict.memory];
    const text = note(verdict.note, RECOLLECTION_NOTE_LIMIT);
    if (!memory || !text) return;

    state.surfaced.add(surfacedKey(memory));
    options.onIntervention({
      kind: 'recollection',
      conversationId: conversation.id,
      trigger: [lines[0].index, lines[lines.length - 1].index],
      note: text,
      sources: [{ memory }],
    });
  }

  async function onEnded(conversation: ConversationInfo) {
    const state = stateFor(conversation);
    conversations.delete(conversation.id);
    if (state.lines.length > 0) {
      for (const m of await candidatesFor(conversation, state.lines))
        state.seen.set(memoryKey(m), m);
      const related = [...state.seen.values()];
      if (related.length > 0) {
        const verdict = await options
          .reflect({ conversation, lines: state.lines, related })
          .catch(() => ({ action: 'none' as const }));
        const text =
          verdict.action === 'surface' ? note(verdict.note, REFLECTION_NOTE_LIMIT) : undefined;
        const sources =
          verdict.action === 'surface'
            ? [...new Set(verdict.memories)]
                .map((i) => related[i])
                .filter((m): m is RecalledMemory => !!m)
            : [];
        if (text && sources.length > 0) {
          options.onIntervention({
            kind: 'reflection',
            conversationId: conversation.id,
            trigger: [state.lines[0].index, state.lines[state.lines.length - 1].index],
            note: text,
            sources: sources.map((memory) => ({ memory })),
          });
        }
      }
    }
    await options.onConversationEnded?.(conversation, state.lines);
  }

  return {
    async handle(event: ConversationEvent): Promise<void> {
      switch (event.type) {
        case 'conversation.started':
          stateFor(event.conversation);
          return;
        case 'conversation.segment':
          return onSegment(event.conversation, event.lines);
        case 'conversation.ended':
          return onEnded(event.conversation);
      }
    },
  };
}
