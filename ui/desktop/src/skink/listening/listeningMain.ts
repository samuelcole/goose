// Call audio for listening (SKK-264). Only Skink's own window gets the
// computer's sound, and its own frame stands in as the video getDisplayMedia
// insists on, so no screen is captured and macOS asks only for audio. Web
// panes live in another session and never reach this handler; an MCP App's
// iframe isn't a top frame, so it's refused.

import type { Session, WebFrameMain } from 'electron';

export interface CallAudioDeps {
  /** True when the frame is the top frame of one of Skink's own windows. */
  isAppWindowFrame: (frame: WebFrameMain) => boolean;
}

export function registerCallAudioCapture(
  session: Pick<Session, 'setDisplayMediaRequestHandler'>,
  { isAppWindowFrame }: CallAudioDeps
): void {
  session.setDisplayMediaRequestHandler((request, callback) => {
    const frame = request.frame;
    if (!frame || frame.parent !== null || !request.audioRequested || !isAppWindowFrame(frame)) {
      callback(null);
      return;
    }
    callback({ video: frame, audio: 'loopback' });
  });
}

/** Electron may hand out different objects for one frame, so frames are compared by id. */
export function sameFrame(a: WebFrameMain, b: WebFrameMain): boolean {
  return a.processId === b.processId && a.routingId === b.routingId;
}
