// The one sign-in onboarding offers up front: a ChatGPT plan is the
// subscription a non-technical person most likely already pays for, and
// goose's chatgpt_codex provider signs in to it in the browser.
import { useState } from 'react';
import { LogIn } from 'lucide-react';
import { acpAuthenticateProvider } from '../../acp/providers';
import { Button } from '../../components/ui/button';
import { defineMessages, useIntl } from '../../i18n';

export const CHATGPT_PROVIDER = 'chatgpt_codex';

const i18n = defineMessages({
  signIn: { id: 'onboarding.chatgpt.signIn', defaultMessage: 'Sign in with ChatGPT' },
  signingIn: {
    id: 'onboarding.chatgpt.signingIn',
    defaultMessage: 'Finish signing in in your browser…',
  },
  failed: {
    id: 'onboarding.chatgpt.failed',
    defaultMessage: "Signing in didn't work. Try again.",
  },
});

interface SignInWithChatGptProps {
  onConfigured: (providerName: string) => void | Promise<void>;
}

export function SignInWithChatGpt({ onConfigured }: SignInWithChatGptProps) {
  const intl = useIntl();
  const [signingIn, setSigningIn] = useState(false);
  const [failed, setFailed] = useState(false);

  const signIn = async () => {
    setSigningIn(true);
    setFailed(false);
    try {
      await acpAuthenticateProvider(CHATGPT_PROVIDER);
    } catch (error) {
      console.error('Signing in to ChatGPT failed:', error);
      setFailed(true);
      setSigningIn(false);
      return;
    }
    await onConfigured(CHATGPT_PROVIDER);
  };

  return (
    <div className="space-y-2">
      <Button size="lg" disabled={signingIn} onClick={() => void signIn()}>
        <LogIn size={18} />
        {signingIn ? intl.formatMessage(i18n.signingIn) : intl.formatMessage(i18n.signIn)}
      </Button>
      {failed && (
        <p className="text-sm text-text-danger" role="alert">
          {intl.formatMessage(i18n.failed)}
        </p>
      )}
    </div>
  );
}
