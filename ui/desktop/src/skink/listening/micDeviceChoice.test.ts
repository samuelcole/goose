import { describe, expect, it } from 'vitest';
import { chooseMicDevice, type AudioDeviceInfo } from './micDeviceChoice';

// Captured from a real Mac with Bluetooth headphones as the default input
// (`system_profiler SPAudioDataType -json`), trimmed to the input-relevant fields.
const realBluetoothDefault: AudioDeviceInfo[] = [
  { _name: 'MX27UC', coreaudio_device_transport: 'coreaudio_device_type_displayport' },
  {
    _name: 'iPhone Microphone',
    coreaudio_device_input: 1,
    coreaudio_device_transport: 'coreaudio_device_type_unknown',
  },
  {
    _name: 'MOMENTUM 4',
    coreaudio_default_audio_input_device: 'spaudio_yes',
    coreaudio_device_input: 1,
    coreaudio_device_transport: 'coreaudio_device_type_bluetooth',
  },
  {
    _name: 'MOMENTUM 4',
    coreaudio_default_audio_output_device: 'spaudio_yes',
    coreaudio_device_output: 2,
    coreaudio_device_transport: 'coreaudio_device_type_bluetooth',
  },
  {
    _name: 'MacBook Pro Microphone',
    coreaudio_device_input: 1,
    coreaudio_device_transport: 'coreaudio_device_type_builtin',
  },
  {
    _name: 'MacBook Pro Speakers',
    coreaudio_device_output: 2,
    coreaudio_device_transport: 'coreaudio_device_type_builtin',
  },
];

describe('chooseMicDevice', () => {
  it('overrides to the built-in mic when the default input is Bluetooth and a built-in mic exists', () => {
    expect(chooseMicDevice(realBluetoothDefault)).toEqual({
      kind: 'override',
      label: 'MacBook Pro Microphone',
    });
  });

  it('leaves the default alone when the default input is not Bluetooth', () => {
    const items: AudioDeviceInfo[] = [
      {
        _name: 'MacBook Pro Microphone',
        coreaudio_default_audio_input_device: 'spaudio_yes',
        coreaudio_device_input: 1,
        coreaudio_device_transport: 'coreaudio_device_type_builtin',
      },
      {
        _name: 'MOMENTUM 4',
        coreaudio_device_input: 1,
        coreaudio_device_transport: 'coreaudio_device_type_bluetooth',
      },
    ];
    expect(chooseMicDevice(items)).toEqual({ kind: 'default' });
  });

  it('leaves the default alone when nothing is marked as the default input', () => {
    const items: AudioDeviceInfo[] = [
      {
        _name: 'MOMENTUM 4',
        coreaudio_device_input: 1,
        coreaudio_device_transport: 'coreaudio_device_type_bluetooth',
      },
    ];
    expect(chooseMicDevice(items)).toEqual({ kind: 'default' });
  });

  it('names the device, and does not override, when Bluetooth is the only microphone', () => {
    const items: AudioDeviceInfo[] = [
      {
        _name: 'MOMENTUM 4',
        coreaudio_default_audio_input_device: 'spaudio_yes',
        coreaudio_device_input: 1,
        coreaudio_device_transport: 'coreaudio_device_type_bluetooth',
      },
      {
        _name: 'MOMENTUM 4',
        coreaudio_default_audio_output_device: 'spaudio_yes',
        coreaudio_device_output: 2,
        coreaudio_device_transport: 'coreaudio_device_type_bluetooth',
      },
    ];
    expect(chooseMicDevice(items)).toEqual({ kind: 'unavailable', device: 'MOMENTUM 4' });
  });

  it('does not mistake a built-in speaker for a built-in mic', () => {
    // The built-in output device is listed before the built-in input device,
    // as it is in real system_profiler output; an input filter that let
    // output-only items through would pick the speaker's name instead.
    const items: AudioDeviceInfo[] = [
      {
        _name: 'MOMENTUM 4',
        coreaudio_default_audio_input_device: 'spaudio_yes',
        coreaudio_device_input: 1,
        coreaudio_device_transport: 'coreaudio_device_type_bluetooth',
      },
      {
        _name: 'MacBook Pro Speakers',
        coreaudio_device_output: 2,
        coreaudio_device_transport: 'coreaudio_device_type_builtin',
      },
      {
        _name: 'MacBook Pro Microphone',
        coreaudio_device_input: 1,
        coreaudio_device_transport: 'coreaudio_device_type_builtin',
      },
    ];
    expect(chooseMicDevice(items)).toEqual({
      kind: 'override',
      label: 'MacBook Pro Microphone',
    });
  });

  it('ignores output-only devices when looking for the default input or a built-in mic', () => {
    // An output device marked as the Bluetooth default, with no matching
    // input device at all, must not be read as "the default input is Bluetooth".
    const items: AudioDeviceInfo[] = [
      {
        _name: 'MOMENTUM 4',
        coreaudio_default_audio_output_device: 'spaudio_yes',
        coreaudio_device_output: 2,
        coreaudio_device_transport: 'coreaudio_device_type_bluetooth',
      },
      {
        _name: 'MacBook Pro Speakers',
        coreaudio_device_output: 2,
        coreaudio_device_transport: 'coreaudio_device_type_builtin',
      },
    ];
    expect(chooseMicDevice(items)).toEqual({ kind: 'default' });
  });
});
