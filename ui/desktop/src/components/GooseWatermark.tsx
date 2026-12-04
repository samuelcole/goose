import { Goose } from './icons';
import { useDeveloperMode } from '../skink/developerMode';

// Skink shows goose's watermark only in Developer mode.
export default function GooseWatermark() {
  const { enabled: developerModeEnabled } = useDeveloperMode();
  if (!developerModeEnabled) {
    return null;
  }

  return (
    <a
      href="https://goose-docs.ai"
      target="_blank"
      rel="noopener noreferrer"
      className="no-drag flex flex-row items-center gap-1 hover:opacity-80 transition-opacity"
    >
      <Goose className="size-5 goose-icon-animation" />
      <span className="text-sm leading-none text-text-secondary -translate-y-px">goose</span>
    </a>
  );
}
