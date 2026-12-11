import { defineMessages, useIntl } from '../../i18n';

const i18n = defineMessages({
  title: { id: 'tryThese.title', defaultMessage: 'Try these' },
  tale: {
    id: 'tryThese.tale',
    defaultMessage: 'Open tale.fyi and find me something good to read tonight.',
  },
  recipe: {
    id: 'tryThese.recipe',
    defaultMessage: 'Find a simple weeknight pasta recipe and open it.',
  },
  news: {
    id: 'tryThese.news',
    defaultMessage: "Open today's top news story and sum it up in three lines.",
  },
});

const PROMPTS = [i18n.tale, i18n.recipe, i18n.news];

interface TryTheseProps {
  onPick: (prompt: string) => void;
}

export default function TryThese({ onPick }: TryTheseProps) {
  const intl = useIntl();
  return (
    <section className="max-w-xl pt-[12vh]" data-testid="try-these">
      <h2 className="text-sm font-medium text-text-muted mb-3">{intl.formatMessage(i18n.title)}</h2>
      <ul className="flex flex-col gap-2">
        {PROMPTS.map((message) => {
          const prompt = intl.formatMessage(message);
          return (
            <li key={message.id}>
              <button
                type="button"
                onClick={() => onPick(prompt)}
                className="w-full text-left rounded-lg border border-border-primary px-4 py-3 text-sm text-text-primary hover:bg-background-secondary cursor-pointer"
              >
                {prompt}
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
