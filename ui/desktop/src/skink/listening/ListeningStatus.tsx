import { defineMessages, useIntl } from '../../i18n';
import type { ListeningState } from './listeningSession';

const i18n = defineMessages({
  preparing: { id: 'listening.status.preparing', defaultMessage: 'Getting ready to listen…' },
  downloading: {
    id: 'listening.status.downloading',
    defaultMessage: 'Downloading speech recognition (about 260 MB): {percent}%',
  },
  listening: {
    id: 'listening.status.listening',
    defaultMessage: 'Listening to your microphone and your calls.',
  },
  micOnly: {
    id: 'listening.status.micOnly',
    defaultMessage:
      "Listening to your microphone. Skink can't hear your calls: allow it in System Settings, Privacy & Security, Screen & System Audio Recording.",
  },
  micRefused: {
    id: 'listening.status.micRefused',
    defaultMessage:
      "Skink can't use your microphone. Allow it in System Settings, Privacy & Security, Microphone, then turn listening on again.",
  },
  bluetoothMic: {
    id: 'listening.status.bluetoothMic',
    defaultMessage:
      "Skink won't use {device} to hear you: that would switch your headphones into their worse two-way mode. Turn listening on again once another microphone is available.",
  },
  speechModelFailed: {
    id: 'listening.status.speechModelFailed',
    defaultMessage:
      "Speech recognition couldn't be downloaded. Check your internet connection, then turn listening on again.",
  },
  failed: {
    id: 'listening.status.failed',
    defaultMessage: 'Listening stopped because something went wrong. Turn it on again to retry.',
  },
});

export function ListeningStatus({ state }: { state: ListeningState }) {
  const intl = useIntl();
  const text = (() => {
    switch (state.status) {
      case 'off':
        return null;
      case 'preparing':
        return state.downloadPercent === undefined
          ? intl.formatMessage(i18n.preparing)
          : intl.formatMessage(i18n.downloading, { percent: Math.round(state.downloadPercent) });
      case 'listening':
        return intl.formatMessage(state.call ? i18n.listening : i18n.micOnly);
      case 'failed':
        if (state.reason === 'bluetoothMic') {
          return intl.formatMessage(i18n.bluetoothMic, { device: state.device });
        }
        return intl.formatMessage(
          state.reason === 'mic'
            ? i18n.micRefused
            : state.reason === 'speechModel'
              ? i18n.speechModelFailed
              : i18n.failed
        );
    }
  })();
  if (!text) return null;
  return (
    <p data-testid="listening-status" className="text-sm text-text-muted">
      {text}
    </p>
  );
}
