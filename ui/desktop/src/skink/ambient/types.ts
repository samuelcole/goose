// Conversations Skink observes alongside the user, and what it may say about
// them (SKK-165). Nothing here can act: an intervention is text with sources.

import type { ConversationReference } from '../memory/types';

export interface TranscriptLine {
  /** Position in the conversation's transcript, from 0. */
  index: number;
  at: string;
  speaker: string;
  /** The user themselves, as opposed to someone else in the conversation. */
  isUser: boolean;
  text: string;
}

/** A transcript line before it is placed in a conversation. */
export type SpokenLine = Omit<TranscriptLine, 'index'>;

export interface ConversationInfo {
  id: string;
  title: string;
  startedAt: string;
}

export type ConversationEvent =
  | { type: 'conversation.started'; conversation: ConversationInfo }
  | { type: 'conversation.segment'; conversation: ConversationInfo; lines: TranscriptLine[] }
  | { type: 'conversation.ended'; conversation: ConversationInfo; endedAt: string };

/** Where in a conversation a memory was said, as memory keeps it. */
export type ConversationSource = ConversationReference;

/** Memory provenance as the memory server returns it (distro/memory/CONTRACT.md). */
export interface MemoryProvenance {
  source: string;
  chat_id: string;
  at: string;
  site: string | null;
  fragment: string | null;
  conversation?: ConversationSource;
}

export interface RecalledMemory {
  content: string;
  provenance: MemoryProvenance | null;
  score?: number;
}

export type Recall = (query: string) => Promise<RecalledMemory[]>;

/** What the cheap, always-on judge may decide about one segment. */
export type JudgeVerdict = { action: 'none' } | { action: 'surface'; memory: number; note: string };

export type Judge = (input: {
  conversation: ConversationInfo;
  lines: TranscriptLine[];
  candidates: RecalledMemory[];
}) => Promise<JudgeVerdict>;

/** What the deeper turn after a conversation may say, or nothing. */
export type ReflectionVerdict =
  { action: 'none' } | { action: 'surface'; memories: number[]; note: string };

export type Reflect = (input: {
  conversation: ConversationInfo;
  lines: TranscriptLine[];
  related: RecalledMemory[];
}) => Promise<ReflectionVerdict>;

export interface InterventionSource {
  memory: RecalledMemory;
}

export interface Intervention {
  kind: 'recollection' | 'reflection';
  conversationId: string;
  /** The transcript lines that prompted it. */
  trigger: [number, number];
  note: string;
  sources: InterventionSource[];
}
