import type { Note } from '../../components/Notes/NoteCard';
import type { HeardConversation } from './conversationKeeper';

/** A heard conversation as a note card: its summary, or its first words when there's none. */
export function noteFor({ conversation, endedAt, summary, lines }: HeardConversation): Note {
  return {
    id: conversation.id,
    at: endedAt,
    heading: conversation.title,
    note: summary ?? `“${lines[0]?.text ?? ''}” …`,
    sources: [
      {
        title: conversation.title,
        at: conversation.startedAt,
        conversationId: conversation.id,
        content: lines.map((line) => `${line.speaker}: ${line.text}`).join('\n'),
      },
    ],
  };
}
