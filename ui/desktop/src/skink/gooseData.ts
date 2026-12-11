import path from 'node:path';
import { sanitizeGoosePathRoot } from '../utils/pathUtils';

export const SKINK_KEYRING_SERVICE = 'Skink';

/**
 * Skink's goose must not share an installed goose's ~/.config/goose or its
 * "goose" keychain item. Setting both in the main process's environment covers
 * goose serve and everything goose launches. An explicit valid value is kept,
 * so checks can still point goose at a throwaway root.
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
  return root;
}
