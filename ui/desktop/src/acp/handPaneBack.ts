import { acpChatSessionStore } from './chatSessionStore';
import { canHandPaneBack, letAgentDrivePane } from './paneControl';
import { acpSteerAppContext } from './prompt';

const HANDED_BACK =
  'The user handed the web pane back to you. You may open, change, point at or close it again in this turn: carry on with what you were doing there.';

/**
 * The user hands the pane back after taking it mid-turn. They presumably did
 * it for a reason, so the agent hears at once, in the running turn, as a note
 * for the model only, not at its next pane call.
 */
export async function handPaneBackToAgent(sessionId: string): Promise<void> {
  if (!canHandPaneBack(sessionId)) return;
  letAgentDrivePane(sessionId, 'handBack');
  const runId = acpChatSessionStore.getSnapshot(sessionId)?.activeRunId;
  if (!runId) return;
  try {
    await acpSteerAppContext(
      sessionId,
      [
        {
          type: 'resource',
          resource: {
            uri: 'skink://web-pane/handed-back',
            mimeType: 'text/plain',
            text: HANDED_BACK,
          },
          annotations: { audience: ['assistant'] },
        },
      ],
      runId
    );
  } catch (error) {
    // The pane is back either way; the agent finds out at its next pane call.
    console.warn('Failed to tell the agent the web pane is back:', error);
  }
}
