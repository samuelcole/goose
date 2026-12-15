// Shown once, the first time listening is turned on (SKK-264): the user is
// responsible for the other people's consent.
import { defineMessages, useIntl } from '../../i18n';
import { Button } from '../../components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../../components/ui/dialog';

const i18n = defineMessages({
  title: { id: 'listening.disclaimer.title', defaultMessage: 'Before Skink listens' },
  what: {
    id: 'listening.disclaimer.what',
    defaultMessage:
      'Skink will hear your microphone and the sound of your calls, and write down what is said on this Mac. No audio is kept, and nothing about your conversations leaves this Mac. If memory is on, what was said is kept in memory.',
  },
  consent: {
    id: 'listening.disclaimer.consent',
    defaultMessage:
      "You're responsible for telling the people you talk with, and for getting their consent where the law requires it.",
  },
  accept: { id: 'listening.disclaimer.accept', defaultMessage: 'Turn on listening' },
  cancel: { id: 'listening.disclaimer.cancel', defaultMessage: 'Cancel' },
});

export function ListeningDisclaimer({
  open,
  onAccept,
  onCancel,
}: {
  open: boolean;
  onAccept: () => void;
  onCancel: () => void;
}) {
  const intl = useIntl();
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onCancel()}>
      <DialogContent className="sm:max-w-[460px]">
        <DialogHeader>
          <DialogTitle>{intl.formatMessage(i18n.title)}</DialogTitle>
          <DialogDescription className="space-y-2 text-left">
            <span className="block">{intl.formatMessage(i18n.what)}</span>
            <span className="block">{intl.formatMessage(i18n.consent)}</span>
          </DialogDescription>
        </DialogHeader>
        <DialogFooter className="pt-2">
          <Button variant="ghost" onClick={onCancel}>
            {intl.formatMessage(i18n.cancel)}
          </Button>
          <Button onClick={onAccept}>{intl.formatMessage(i18n.accept)}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
