import { test, expect } from './fixtures';

// Onboarding through a real Otari to a first reply (distro/otari.md).
// Needs a running Otari, a key for it, and a throwaway goose data
// directory, so it can never touch a real configuration:
//
//   OTARI_E2E_KEY=<key> GOOSE_PATH_ROOT=$(mktemp -d) XDG_CONFIG_HOME=$(mktemp -d) \
//     GOOSE_DISABLE_KEYRING=1 pnpm run test-e2e otari-onboarding
const key = process.env.OTARI_E2E_KEY;
const isolated = Boolean(process.env.GOOSE_PATH_ROOT);

test.describe('Otari onboarding', () => {
  test.skip(!key || !isolated, 'needs OTARI_E2E_KEY and a throwaway GOOSE_PATH_ROOT');

  test('connects to a local Otari and gets one reply through it', async ({ goosePage }) => {
    test.setTimeout(240_000);
    const page = goosePage;

    await expect(page.getByText('Otari is running on this computer.')).toBeVisible();
    if (await page.getByText("This Otari doesn't offer sign-in for apps", { exact: false }).count()) {
      await expect(page.getByRole('button', { name: 'Connect', exact: true })).toHaveCount(0);
    } else {
      await page.getByRole('button', { name: 'Use an API key instead' }).click();
    }
    await page.getByLabel('API key').fill(key!);
    await page.getByRole('button', { name: 'Use key' }).click();
    await expect(page.getByLabel('Model')).toBeVisible();
    await page.getByRole('button', { name: 'Use this model' }).click();
    await expect(page.getByText('Connected to Otari')).toBeVisible({ timeout: 90_000 });
    await page.getByRole('button', { name: 'Get Started' }).click();

    const input = page.locator('textarea').first();
    await input.fill('Reply with exactly three words: hello from Otari');
    await input.press('Enter');

    // The whole reply in one message. Split one message per chunk, no element
    // holds the phrase on its own, and the prompt bubble holds more than it.
    const reply = page.getByText(/^\s*hello from otari[.!]?\s*$/i);
    await expect(reply).toBeVisible({ timeout: 120_000 });
    // One stream is one message, even though Otari 0.54 changes the chunk id
    // on every chunk.
    await expect(page.getByText(/^\s*(hello|from|Ot|ari)\s*$/i)).toHaveCount(0);
  });
});
