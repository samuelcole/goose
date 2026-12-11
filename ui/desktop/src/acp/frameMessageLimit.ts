// An MCP App frame's ui/message lands in the chat box (a site's as a draft, an
// installed extension's as a sent message). These limits stop a buggy or
// hostile frame from flooding it; a refused message throws, which the bridge
// returns to the frame as an error.
export const FRAME_MESSAGE_MAX_LENGTH = 8000;
export const FRAME_MESSAGE_BURST = 2;
export const FRAME_MESSAGE_WINDOW_MS = 5000;

/** Makes the check for one frame's messages; each frame needs its own. */
export function createFrameMessageLimit(now: () => number = Date.now): (text: string) => void {
  const accepted: number[] = [];
  return (text) => {
    if (text.length > FRAME_MESSAGE_MAX_LENGTH) {
      throw new Error(`Message is longer than ${FRAME_MESSAGE_MAX_LENGTH} characters`);
    }
    const time = now();
    while (accepted.length > 0 && time - accepted[0] >= FRAME_MESSAGE_WINDOW_MS) {
      accepted.shift();
    }
    if (accepted.length >= FRAME_MESSAGE_BURST) {
      throw new Error(
        `Too many messages: at most ${FRAME_MESSAGE_BURST} every ${FRAME_MESSAGE_WINDOW_MS / 1000} seconds`
      );
    }
    accepted.push(time);
  };
}
