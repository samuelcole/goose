import { useState } from 'react';
import { Button } from '../ui/button';
import { defineMessages, useIntl } from '../../i18n';
import CeilingQuestion from './CeilingQuestion';
import MemoryQuestion, { useMemoryQuestionNeeded } from './MemoryQuestion';
import { suggestedModelName } from '../../skink/localModels/catalog';

const i18n = defineMessages({
  localModelReady: {
    id: 'onboardingSuccess.localModelReady',
    defaultMessage: 'Local model ready',
  },
  onThisComputer: {
    id: 'onboardingSuccess.onThisComputer',
    defaultMessage: '{modelName} on this computer',
  },
  connectedTo: {
    id: 'onboardingSuccess.connectedTo',
    defaultMessage: 'Connected to {providerName}',
  },
  allSet: {
    id: 'onboardingSuccess.allSet',
    defaultMessage: "You're all set.",
  },
  getStarted: {
    id: 'onboardingSuccess.getStarted',
    defaultMessage: 'Get Started',
  },
});

interface OnboardingSuccessProps {
  providerName: string;
  providerId: string;
  modelId: string | null;
  onFinish: (telemetryEnabled: boolean) => void;
}

export default function OnboardingSuccess({
  providerName,
  providerId,
  modelId,
  onFinish,
}: OnboardingSuccessProps) {
  const intl = useIntl();
  const memoryNeeded = useMemoryQuestionNeeded();
  const [step, setStep] = useState<'ready' | 'memory'>('ready');

  const modelName = suggestedModelName(providerId, modelId);
  const heading = modelName
    ? intl.formatMessage(i18n.onThisComputer, { modelName })
    : providerId === 'local'
      ? intl.formatMessage(i18n.localModelReady)
      : intl.formatMessage(i18n.connectedTo, { providerName });

  // Memory gets its own step, and only where turning it on installs something
  // (a packaged app); a run from the repo already has it.
  const next = () => (step === 'ready' && memoryNeeded ? setStep('memory') : onFinish(false));

  return (
    <div className="h-screen w-full bg-background-default overflow-hidden">
      <div className="h-full overflow-y-auto">
        <div className="flex flex-col items-center justify-center h-full p-4">
          <div className="max-w-md w-full mx-auto text-center">
            {step === 'ready' ? (
              <>
                <div className="mb-8">
                  <div className="inline-flex items-center justify-center w-12 h-12 rounded-full bg-green-500/10 mb-4">
                    <svg
                      className="w-6 h-6 text-green-500"
                      fill="none"
                      stroke="currentColor"
                      viewBox="0 0 24 24"
                    >
                      <path
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        strokeWidth={2}
                        d="M5 13l4 4L19 7"
                      />
                    </svg>
                  </div>
                  <h2 className="text-xl font-light text-text-default mb-1">{heading}</h2>
                  <p className="text-text-muted text-sm">{intl.formatMessage(i18n.allSet)}</p>
                </div>

                <CeilingQuestion />
              </>
            ) : (
              <MemoryQuestion />
            )}

            <Button onClick={next} disabled={memoryNeeded === null} className="w-full">
              {intl.formatMessage(i18n.getStarted)}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
