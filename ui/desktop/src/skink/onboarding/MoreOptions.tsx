// A link-styled toggle and the boxed section it opens. Onboarding keeps
// anything a first-time user doesn't need (API keys, server addresses, the
// full provider list) behind it.
import { useId, type ReactNode } from 'react';
import { defineMessages, useIntl } from '../../i18n';

const i18n = defineMessages({
  moreOptions: { id: 'onboarding.moreOptions', defaultMessage: 'More options' },
});

export const LINK_CLASS =
  'cursor-pointer text-sm text-text-muted underline-offset-4 hover:text-text-default hover:underline transition-colors';

interface MoreOptionsProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: ReactNode;
}

export function MoreOptions({ open, onOpenChange, children }: MoreOptionsProps) {
  const intl = useIntl();
  const label = intl.formatMessage(i18n.moreOptions);
  const sectionId = useId();
  return (
    <div className="space-y-3">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={sectionId}
        className={LINK_CLASS}
        onClick={() => onOpenChange(!open)}
      >
        {label}
      </button>
      {open && (
        <div
          id={sectionId}
          role="group"
          aria-label={label}
          className="space-y-4 rounded-xl border border-border-default bg-background-muted p-4"
        >
          {children}
        </div>
      )}
    </div>
  );
}
