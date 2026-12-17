// The two things Skink listens to, as 16 kHz mono samples. The mic asks the
// browser for echo cancellation, and (SKK-313) the built-in one when the
// default is a Bluetooth headset, so listening doesn't switch it into its
// worse two-way mode. The call's audio is the system's sound, granted to
// Skink's own window by `registerCallAudioCapture` in the main process; the
// video track Chromium insists on is Skink's own window, and is stopped at
// once.

import type { OpenSource } from './listener';
import { SAMPLE_RATE } from './listener';
import type { MicDeviceChoice } from './micDeviceChoice';

/** Thrown instead of opening the only microphone there is, when it's a
 * Bluetooth headset: using it would switch it into its worse two-way mode
 * just to hear the user outside a call. `device` is its name, for the
 * status card to say why. */
export class BluetoothMicUnavailableError extends Error {
  constructor(public readonly device: string) {
    super(`${device} is the only microphone, and it's a Bluetooth headset`);
  }
}

const BASE_MIC_CONSTRAINTS: MediaTrackConstraints = {
  echoCancellation: true,
  noiseSuppression: true,
  autoGainControl: true,
};

/** Chromium adds the transport to the name macOS gives a device, as in
 * "MacBook Pro Microphone (Built-in)" or "MOMENTUM 4 (Bluetooth)". */
function isNamed(label: string, name: string): boolean {
  return label === name || (label.startsWith(`${name} (`) && label.endsWith(')'));
}

/** Pure: picked from the main process's device choice and the renderer's
 * own device list, so the policy is tested without real audio APIs. The
 * built-in device is matched by its macOS name. */
export function micConstraints(
  choice: MicDeviceChoice,
  devices: MediaDeviceInfo[]
): MediaTrackConstraints {
  if (choice.kind === 'unavailable') throw new BluetoothMicUnavailableError(choice.device);
  if (choice.kind === 'default') return { ...BASE_MIC_CONSTRAINTS };
  const match = devices.find((d) => d.kind === 'audioinput' && isNamed(d.label, choice.label));
  return match
    ? { ...BASE_MIC_CONSTRAINTS, deviceId: { exact: match.deviceId } }
    : { ...BASE_MIC_CONSTRAINTS };
}

const WORKLET_URL = new URL('audio-capture-worklet.js', window.location.href.split('#')[0]).href;

async function samplesFrom(stream: MediaStream, onChunk: (samples: Float32Array) => void) {
  const context = new AudioContext({ sampleRate: SAMPLE_RATE });
  try {
    await context.audioWorklet.addModule(WORKLET_URL);
  } catch (error) {
    await context.close();
    throw error;
  }
  const input = context.createMediaStreamSource(stream);
  const worklet = new AudioWorkletNode(context, 'audio-capture');
  worklet.port.onmessage = (event: MessageEvent<Float32Array>) => onChunk(event.data);
  // A silent output keeps the worklet running without playing anything back.
  const silence = context.createGain();
  silence.gain.value = 0;
  input.connect(worklet).connect(silence).connect(context.destination);
  return () => {
    worklet.port.onmessage = null;
    input.disconnect();
    worklet.disconnect();
    for (const track of stream.getTracks()) track.stop();
    void context.close();
  };
}

async function callAudio(): Promise<MediaStream> {
  const stream = await navigator.mediaDevices.getDisplayMedia({ audio: true, video: true });
  for (const track of stream.getVideoTracks()) track.stop();
  if (stream.getAudioTracks().length === 0) throw new Error('No call audio was shared');
  return stream;
}

async function micAudio(): Promise<MediaStream> {
  const choice = await window.electron.getMicDeviceChoice();
  const devices = await navigator.mediaDevices.enumerateDevices();
  return navigator.mediaDevices.getUserMedia({ audio: micConstraints(choice, devices) });
}

export const openAudioSource: OpenSource = async (source, onChunk) => {
  const stream = source === 'mic' ? await micAudio() : await callAudio();
  try {
    return await samplesFrom(stream, onChunk);
  } catch (error) {
    for (const track of stream.getTracks()) track.stop();
    throw error;
  }
};
