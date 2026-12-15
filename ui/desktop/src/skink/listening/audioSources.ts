// The two things Skink listens to, as 16 kHz mono samples. The mic asks the
// browser for echo cancellation. The call's audio is the system's sound,
// granted to Skink's own window by `registerCallAudioCapture` in the main
// process; the video track Chromium insists on is Skink's own window, and is
// stopped at once.

import type { OpenSource } from './listener';
import { SAMPLE_RATE } from './listener';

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

export const openAudioSource: OpenSource = async (source, onChunk) => {
  const stream =
    source === 'mic'
      ? await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        })
      : await callAudio();
  try {
    return await samplesFrom(stream, onChunk);
  } catch (error) {
    for (const track of stream.getTracks()) track.stop();
    throw error;
  }
};
