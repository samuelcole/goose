// Onboarding asks only the ceiling (distro/web-panes.md, "Acting levels").
import { useSyncExternalStore } from 'react';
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
    id: 'onboarding.ceiling.question',
    defaultMessage:
      'On websites, should your agent only guide you, point at things, click with your OK, or just do it?',
  },
  always: {
    id: 'onboarding.ceiling.always',
    defaultMessage:
      'Submitting most forms, clicking near payment or password fields, and anything your agent says may pay, post, send or delete always ask. You can change this in Settings.',
  },
});

const LEVELS: ActingLevel[] = [1, 2, 3, 4];

export default function CeilingQuestion() {
  const intl = useIntl();
  const label = useLevelLabel();
  const prefs = useSyncExternalStore(subscribeToLevels, getActingPrefs);
  return (
    <fieldset className="mb-6 text-left" data-testid="onboarding-ceiling">
      <legend className="mb-2 text-sm text-text-default">
        {intl.formatMessage(i18n.question)}
      </legend>
      <div className="space-y-1">
        {LEVELS.map((level) => (
          <label key={level} className="flex items-center gap-2 text-sm text-text-default">
            <input
              type="radio"
              name="acting-ceiling"
              value={level}
              checked={prefs.ceiling === level}
              onChange={() => setOverallPrefs({ ceiling: level })}
            />
            {label(level)}
          </label>
        ))}
      </div>
      <p className="mt-2 text-xs text-text-muted">{intl.formatMessage(i18n.always)}</p>
    </fieldset>
  );
}
