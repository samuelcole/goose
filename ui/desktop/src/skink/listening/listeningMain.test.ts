import { describe, expect, it, vi } from 'vitest';
import type { WebFrameMain } from 'electron';
import { registerCallAudioCapture, sameFrame } from './listeningMain';

type Handler = Parameters<
  typeof registerCallAudioCapture
>[0]['setDisplayMediaRequestHandler'] extends (h: infer H) => void
  ? NonNullable<H>
  : never;

function setup(appWindow: boolean) {
  let handler!: Handler;
  const session = { setDisplayMediaRequestHandler: (h: Handler) => (handler = h) };
  registerCallAudioCapture(session as never, { isAppWindowFrame: () => appWindow });
  return (request: Record<string, unknown>) => {
    const callback = vi.fn();
    handler(
      {
        securityOrigin: 'http://localhost:5173',
        videoRequested: true,
        audioRequested: true,
        userGesture: true,
        ...request,
      } as never,
      callback
    );
    return callback.mock.calls[0][0];
  };
}

const topFrame = () => {
  const frame: Record<string, unknown> = { parent: null, processId: 4, routingId: 1 };
  return frame;
};

describe('registerCallAudioCapture', () => {
  it("gives Skink's own window the call audio, with its own frame as the video so no screen is captured", () => {
    const frame = topFrame();
    expect(setup(true)({ frame })).toEqual({ video: frame, audio: 'loopback' });
  });

  it('refuses a frame inside the window, such as an MCP App', () => {
    const frame = { parent: topFrame(), processId: 4, routingId: 2 };
    expect(setup(true)({ frame })).toBeNull();
  });

  it("refuses anything that isn't one of Skink's windows", () => {
    expect(setup(false)({ frame: topFrame() })).toBeNull();
  });

  it('refuses a request that has lost its frame', () => {
    expect(setup(true)({ frame: null })).toBeNull();
  });

  it('refuses a request that asks for no audio', () => {
    expect(setup(true)({ frame: topFrame(), audioRequested: false })).toBeNull();
  });
});

describe('sameFrame', () => {
  it('matches frames by process and routing id, not by object', () => {
    const a = { processId: 4, routingId: 1 } as unknown as WebFrameMain;
    expect(sameFrame(a, { processId: 4, routingId: 1 } as unknown as WebFrameMain)).toBe(true);
    expect(sameFrame(a, { processId: 4, routingId: 2 } as unknown as WebFrameMain)).toBe(false);
    expect(sameFrame(a, { processId: 5, routingId: 1 } as unknown as WebFrameMain)).toBe(false);
  });
});
