// The desktop app's side of the memory contract in distro/memory/CONTRACT.md.

export type MemoryMode = 'off' | 'turn' | 'tools' | 'both';

export const DEFAULT_MEMORY_MODE: MemoryMode = 'turn';

export interface MemoryProvenance {
  source: 'user_turn';
  chat_id: string;
  at: string;
  site: null;
  fragment: null;
}

export interface RecalledMemory {
  content: string;
  provenance: MemoryProvenance;
  score?: number;
}

export const TURN_RECALL_LIMITS = {
  timeoutMs: 2500,
  maxMemories: 5,
  maxCharsPerMemory: 1000,
  maxTotalChars: 4000,
} as const;

export const RETAIN_MAX_CHARS = 4000;
export const RECALL_QUERY_MAX_CHARS = 1000;

// Exposed on window.electron.memory by the preload script. Every call
// resolves; when memory is off, not ready or failing, recall gives [] and
// retain does nothing. The main process sets provenance from the session it
// is told about and its own clock.
export interface MemoryBridge {
  getMode(): Promise<MemoryMode>;
  recallForTurn(sessionId: string, text: string): Promise<RecalledMemory[]>;
  retainUserTurn(sessionId: string, text: string): Promise<void>;
}
