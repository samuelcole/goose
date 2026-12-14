import path from 'node:path';
import { sanitizeGoosePathRoot } from '../utils/pathUtils';

export const SKINK_KEYRING_SERVICE = 'Skink';

// Thinking tokens a model on this computer may spend before it must answer.
// Uncapped, small models think for minutes and the chat looks stuck.
export const SKINK_LOCAL_THINKING_BUDGET = 2048;

/**
 * Skink's goose must not share an installed goose's ~/.config/goose or its
 * "goose" keychain item, and its local models get a thinking budget. Setting
 * these in the main process's environment covers goose serve and everything
 * goose launches. An explicit valid value is kept, so checks can still point
 * goose at a throwaway root or try another budget.
 */
export function applySkinkGooseData(
  env: Record<string, string | undefined>,
  userDataDir: string
): string {
  const root = sanitizeGoosePathRoot(env) ?? path.join(userDataDir, 'goose');
  env.GOOSE_PATH_ROOT = root;
  if (!env.GOOSE_KEYRING_SERVICE?.trim()) {
    env.GOOSE_KEYRING_SERVICE = SKINK_KEYRING_SERVICE;
  }
  if (!env.GOOSE_LOCAL_THINKING_BUDGET?.trim()) {
    env.GOOSE_LOCAL_THINKING_BUDGET = String(SKINK_LOCAL_THINKING_BUDGET);
  }
  return root;
}
