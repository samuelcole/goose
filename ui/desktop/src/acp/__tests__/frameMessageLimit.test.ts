import { describe, expect, it } from 'vitest';
import {
  FRAME_MESSAGE_BURST,
  FRAME_MESSAGE_MAX_LENGTH,
  FRAME_MESSAGE_WINDOW_MS,
  createFrameMessageLimit,
} from '../frameMessageLimit';

function clock(start = 1_000_000) {
  const time = { now: start };
  return { time, now: () => time.now };
}

describe('createFrameMessageLimit', () => {
  it('accepts a message at the length limit and refuses one past it', () => {
    const check = createFrameMessageLimit(clock().now);
    expect(() => check('a'.repeat(FRAME_MESSAGE_MAX_LENGTH))).not.toThrow();
    expect(() => check('a'.repeat(FRAME_MESSAGE_MAX_LENGTH + 1))).toThrow(
      `Message is longer than ${FRAME_MESSAGE_MAX_LENGTH} characters`
    );
  });

  it('refuses a message past the burst within the window', () => {
    const check = createFrameMessageLimit(clock().now);
    for (let i = 0; i < FRAME_MESSAGE_BURST; i++) check('hi');
    expect(() => check('hi')).toThrow('Too many messages');
  });

  it('accepts messages again once the window has passed', () => {
    const { time, now } = clock();
    const check = createFrameMessageLimit(now);
    for (let i = 0; i < FRAME_MESSAGE_BURST; i++) check('hi');
    time.now += FRAME_MESSAGE_WINDOW_MS - 1;
    expect(() => check('hi')).toThrow('Too many messages');
    time.now += 1;
    expect(() => check('hi')).not.toThrow();
  });

  it('does not count refused messages against the rate', () => {
    const check = createFrameMessageLimit(clock().now);
    expect(() => check('a'.repeat(FRAME_MESSAGE_MAX_LENGTH + 1))).toThrow();
    for (let i = 0; i < FRAME_MESSAGE_BURST; i++) check('hi');
    expect(() => check('hi')).toThrow('Too many messages');
  });

  it('keeps a separate count for each frame', () => {
    const { now } = clock();
    const first = createFrameMessageLimit(now);
    const second = createFrameMessageLimit(now);
    for (let i = 0; i < FRAME_MESSAGE_BURST; i++) first('hi');
    expect(() => second('hi')).not.toThrow();
  });
});
