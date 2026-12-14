// Turns a recorded transcript into the events a live conversation would send,
// and a finished conversation into the memories Skink keeps of it (SKK-165).
import type {
  ConversationEvent,
  ConversationInfo,
  MemoryProvenance,
  TranscriptLine,
} from './types';

export interface TranscriptFixture {
  id: string;
  title: string;
  startedAt: string;
  lines: { at: string; speaker: string; text: string; user?: boolean }[];
}

export function transcriptLines(fixture: TranscriptFixture): TranscriptLine[] {
  return fixture.lines.map((l, index) => ({
    index,
    at: l.at,
    speaker: l.speaker,
    isUser: l.user === true,
    text: l.text,
  }));
}

export function replayEvents(fixture: TranscriptFixture, segmentSize = 2): ConversationEvent[] {
  const conversation: ConversationInfo = {
    id: fixture.id,
    title: fixture.title,
    startedAt: fixture.startedAt,
  };
  const lines = transcriptLines(fixture);
  const events: ConversationEvent[] = [{ type: 'conversation.started', conversation }];
  for (let i = 0; i < lines.length; i += segmentSize) {
    events.push({
      type: 'conversation.segment',
      conversation,
      lines: lines.slice(i, i + segmentSize),
    });
  }
  const last = lines[lines.length - 1];
  events.push({ type: 'conversation.ended', conversation, endedAt: last?.at ?? fixture.startedAt });
  return events;
}

export interface ConversationMemory {
  content: string;
  provenance: MemoryProvenance;
}

/** What is kept of a finished conversation: who said what, in short spans,
 * each naming the lines it came from. No audio, and nothing interpreted. */
export function conversationMemories(
  conversation: ConversationInfo,
  lines: TranscriptLine[],
  spanSize = 3
): ConversationMemory[] {
  const memories: ConversationMemory[] = [];
  for (let i = 0; i < lines.length; i += spanSize) {
    const span = lines.slice(i, i + spanSize);
    const said = span.map((l) => `${l.isUser ? 'The user' : l.speaker}: ${l.text}`).join('\n');
    memories.push({
      content: `In "${conversation.title}" on ${span[0].at.slice(0, 10)}:\n${said}`,
      provenance: {
        source: 'conversation',
        chat_id: 'ambient',
        at: span[0].at,
        site: null,
        fragment: null,
        conversation: {
          id: conversation.id,
          title: conversation.title,
          lines: [span[0].index, span[span.length - 1].index],
        },
      },
    });
  }
  return memories;
}
