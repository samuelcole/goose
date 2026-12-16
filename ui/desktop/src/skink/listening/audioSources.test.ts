import { describe, expect, it } from 'vitest';
import { BluetoothMicUnavailableError, micConstraints } from './audioSources';

const devices = (labels: string[]): MediaDeviceInfo[] =>
  labels.map(
    (label, i) =>
      ({ kind: 'audioinput', deviceId: `id-${i}`, label, groupId: `g-${i}` }) as MediaDeviceInfo
  );

describe('micConstraints', () => {
  it('asks for the default device, with no deviceId, when nothing needs overriding', () => {
    expect(micConstraints({ kind: 'default' }, devices(['MacBook Pro Microphone']))).toEqual({
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    });
  });

  it('asks for the matching device by name when overriding to the built-in mic', () => {
    const constraints = micConstraints(
      { kind: 'override', label: 'MacBook Pro Microphone' },
      devices(['External Mic', 'MacBook Pro Microphone'])
    );
    expect(constraints).toEqual({
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
      deviceId: { exact: 'id-1' },
    });
  });

  it('falls back to the default device when the named device is not in the list', () => {
    // Can happen on the very first-ever permission grant, before Chromium
    // has real labels to match against.
    const constraints = micConstraints(
      { kind: 'override', label: 'MacBook Pro Microphone' },
      devices([''])
    );
    expect(constraints).toEqual({
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    });
  });

  it('throws, naming the device, instead of taking the only microphone', () => {
    expect(() =>
      micConstraints({ kind: 'unavailable', device: 'MOMENTUM 4' }, devices([]))
    ).toThrow(BluetoothMicUnavailableError);
    try {
      micConstraints({ kind: 'unavailable', device: 'MOMENTUM 4' }, devices([]));
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(BluetoothMicUnavailableError);
      expect((error as BluetoothMicUnavailableError).device).toBe('MOMENTUM 4');
    }
  });
});
