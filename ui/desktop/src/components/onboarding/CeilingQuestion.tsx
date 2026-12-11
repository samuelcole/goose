// Onboarding asks only the ceiling (distro/web-panes.md, "Acting levels"), as
// a slider over the four levels. What always asks is explained in Settings.
import { useSyncExternalStore, type KeyboardEvent } from 'react';
import {
  getActingPrefs,
  setOverallPrefs,
  subscribeToLevels,
  type ActingLevel,
} from '../../acp/siteLevels';
import { defineMessages, useIntl } from '../../i18n';
import { useLevelLabel } from '../WebPane/ActingControls';

const i18n = defineMessages({
  question: {
    id: 'onboarding.ceiling.slider',
    defaultMessage: 'How much should Skink do on websites?',
  },
  least: { id: 'onboarding.ceiling.least', defaultMessage: 'Shows me how' },
  most: { id: 'onboarding.ceiling.most', defaultMessage: 'Does it for me' },
});

const LEVELS: ActingLevel[] = [1, 2, 3, 4];
const MIN = LEVELS[0];
const MAX = LEVELS[LEVELS.length - 1];

function clamp(level: number): ActingLevel {
  return Math.min(MAX, Math.max(MIN, level)) as ActingLevel;
}

function position(level: ActingLevel): string {
  return `${((level - MIN) / (MAX - MIN)) * 100}%`;
}

export default function CeilingQuestion() {
  const intl = useIntl();
  const label = useLevelLabel();
  const { ceiling } = useSyncExternalStore(subscribeToLevels, getActingPrefs);
  const question = intl.formatMessage(i18n.question);

  const choose = (level: ActingLevel) => setOverallPrefs({ ceiling: level });

  const onKeyDown = (event: KeyboardEvent) => {
    const next: Record<string, ActingLevel> = {
      ArrowRight: clamp(ceiling + 1),
      ArrowUp: clamp(ceiling + 1),
      ArrowLeft: clamp(ceiling - 1),
      ArrowDown: clamp(ceiling - 1),
      Home: MIN,
      End: MAX,
    };
    if (!(event.key in next)) return;
    event.preventDefault();
    choose(next[event.key]);
  };

  return (
    <div className="mb-8 text-left" data-testid="onboarding-ceiling">
      <p className="mb-4 text-sm text-text-default">{question}</p>
      <div
        role="slider"
        tabIndex={0}
        aria-label={question}
        aria-valuemin={MIN}
        aria-valuemax={MAX}
        aria-valuenow={ceiling}
        aria-valuetext={label(ceiling)}
        onKeyDown={onKeyDown}
        className="relative mx-3 h-6 cursor-pointer rounded focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
      >
        <div className="absolute left-0 right-0 top-1/2 h-1 -translate-y-1/2 rounded-full bg-border-default" />
        <div
          className="absolute left-0 top-1/2 h-1 -translate-y-1/2 rounded-full bg-text-default"
          style={{ width: position(ceiling) }}
        />
        {LEVELS.map((level) => (
          <span
            key={level}
            aria-hidden
            onClick={() => choose(level)}
            className="absolute top-1/2 flex h-6 w-6 -translate-x-1/2 -translate-y-1/2 items-center justify-center"
            style={{ left: position(level) }}
          >
            <span
              className={`block rounded-full ${
                level === ceiling
                  ? 'h-5 w-5 bg-text-default shadow'
                  : `h-2 w-2 ${level < ceiling ? 'bg-text-default' : 'bg-border-default'}`
              }`}
            />
          </span>
        ))}
      </div>
      <div className="mt-2 flex justify-between text-xs text-text-muted">
        <span>{intl.formatMessage(i18n.least)}</span>
        <span>{intl.formatMessage(i18n.most)}</span>
      </div>
      <p className="mt-3 text-center text-sm font-medium text-text-default" aria-hidden>
        {label(ceiling)}
      </p>
    </div>
  );
}
