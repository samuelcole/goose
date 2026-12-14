// Onboarding asks only the ceiling (distro/web-panes.md, "Acting levels"), as
// a slider over the four levels. What always asks is explained in Settings.
import { useRef, useSyncExternalStore, type KeyboardEvent, type PointerEvent } from 'react';
import {
  getActingPrefs,
  setOverallPrefs,
  subscribeToLevels,
  ACTING_LEVELS,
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

// The slider moves by position, not by level number: the numbers skip the
// level that was merged into guiding.
const LAST = ACTING_LEVELS.length - 1;

function levelAt(index: number): ActingLevel {
  return ACTING_LEVELS[Math.min(LAST, Math.max(0, index))];
}

function indexOf(level: ActingLevel): number {
  return ACTING_LEVELS.indexOf(level);
}

function position(level: ActingLevel): string {
  return `${(indexOf(level) / LAST) * 100}%`;
}

export default function CeilingQuestion() {
  const intl = useIntl();
  const label = useLevelLabel();
  const { ceiling } = useSyncExternalStore(subscribeToLevels, getActingPrefs);
  const question = intl.formatMessage(i18n.question);

  const choose = (level: ActingLevel) => {
    if (level !== getActingPrefs().ceiling) setOverallPrefs({ ceiling: level });
  };
  const dragging = useRef(false);

  const chooseAt = (event: PointerEvent<HTMLDivElement>) => {
    const { left, width } = event.currentTarget.getBoundingClientRect();
    if (width <= 0) return;
    const fraction = Math.min(1, Math.max(0, (event.clientX - left) / width));
    choose(levelAt(Math.round(fraction * LAST)));
  };

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    dragging.current = true;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    chooseAt(event);
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (dragging.current) chooseAt(event);
  };
  const stopDragging = () => {
    dragging.current = false;
  };

  const onKeyDown = (event: KeyboardEvent) => {
    const next: Record<string, ActingLevel> = {
      ArrowRight: levelAt(indexOf(ceiling) + 1),
      ArrowUp: levelAt(indexOf(ceiling) + 1),
      ArrowLeft: levelAt(indexOf(ceiling) - 1),
      ArrowDown: levelAt(indexOf(ceiling) - 1),
      Home: levelAt(0),
      End: levelAt(LAST),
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
        aria-valuemin={1}
        aria-valuemax={ACTING_LEVELS.length}
        aria-valuenow={indexOf(ceiling) + 1}
        aria-valuetext={label(ceiling)}
        onKeyDown={onKeyDown}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={stopDragging}
        onPointerCancel={stopDragging}
        className="relative mx-3 h-6 cursor-pointer touch-none select-none rounded focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
      >
        <div className="absolute left-0 right-0 top-1/2 h-1 -translate-y-1/2 rounded-full bg-border-primary" />
        <div
          className="absolute left-0 top-1/2 h-1 -translate-y-1/2 rounded-full bg-background-inverse"
          style={{ width: position(ceiling) }}
        />
        {ACTING_LEVELS.map((level) => (
          <span
            key={level}
            aria-hidden
            className="absolute top-1/2 flex h-6 w-6 -translate-x-1/2 -translate-y-1/2 items-center justify-center"
            style={{ left: position(level) }}
          >
            <span
              className={`block rounded-full ${
                level === ceiling
                  ? 'h-5 w-5 bg-background-inverse shadow'
                  : `h-2 w-2 ${level < ceiling ? 'bg-background-inverse' : 'bg-border-primary'}`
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
