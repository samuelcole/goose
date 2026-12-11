export const FRAME_MESSAGE_MAX_LENGTH = 8000;
export const FRAME_MESSAGE_BURST = 2;
export const FRAME_MESSAGE_WINDOW_MS = 5000;

export function createFrameMessageLimit(_now: () => number = Date.now): (text: string) => void {
  return () => {};
}
