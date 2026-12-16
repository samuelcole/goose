// SKK-313: picks which microphone listening should open, so a Bluetooth
// headset isn't switched into its worse two-way (HFP) mode just to hear the
// user outside a call. macOS reports each audio device's connection kind
// through `system_profiler`; Chromium's own device list carries no such
// signal, only a name to match against it.

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);

/** One `system_profiler SPAudioDataType -json` item. A device with only
 * input, only output, or both appears as one item either way. */
export interface AudioDeviceInfo {
  _name: string;
  coreaudio_device_input?: number;
  coreaudio_device_output?: number;
  coreaudio_device_transport?: string;
  coreaudio_default_audio_input_device?: string;
  coreaudio_default_audio_output_device?: string;
}

export type MicDeviceChoice =
  | { kind: 'default' }
  | { kind: 'override'; label: string }
  | { kind: 'unavailable'; reason: string };

const BLUETOOTH = 'coreaudio_device_type_bluetooth';
const BUILTIN = 'coreaudio_device_type_builtin';

/** Pure: decided from macOS's own device list, so it's tested without real hardware. */
export function chooseMicDevice(items: AudioDeviceInfo[]): MicDeviceChoice {
  const inputs = items.filter((item) => (item.coreaudio_device_input ?? 0) > 0);
  const current = inputs.find(
    (item) => item.coreaudio_default_audio_input_device === 'spaudio_yes'
  );
  if (!current || current.coreaudio_device_transport !== BLUETOOTH) return { kind: 'default' };
  const builtin = inputs.find((item) => item.coreaudio_device_transport === BUILTIN);
  if (!builtin) {
    return {
      kind: 'unavailable',
      reason: `${current._name} is the only microphone, and using it would switch your headphones into their worse two-way mode.`,
    };
  }
  return { kind: 'override', label: builtin._name };
}

/** Unknown is treated as "nothing to override": better to listen through
 * whatever's already default than to silently turn the mic off. */
export async function getMicDeviceChoice(): Promise<MicDeviceChoice> {
  try {
    const { stdout } = await run('system_profiler', ['SPAudioDataType', '-json']);
    const parsed = JSON.parse(stdout) as { SPAudioDataType?: { _items?: AudioDeviceInfo[] }[] };
    return chooseMicDevice(parsed.SPAudioDataType?.[0]?._items ?? []);
  } catch {
    return { kind: 'default' };
  }
}
