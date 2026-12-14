import { test, expect } from './fixtures';

// Onboarding through a real Otari to a first reply (distro/otari.md).
// Needs a running Otari and a key for it. The fixture's throwaway profile
// keeps it away from any real configuration:
//
//   OTARI_E2E_KEY=<key> pnpm run test-e2e otari-onboarding
const key = process.env.OTARI_E2E_KEY;

test.describe('Otari onboarding', () => {
  test.skip(!key, 'needs a running Otari and OTARI_E2E_KEY');

  test('connects to a local Otari and gets one reply through it', async ({ goosePage }) => {
    test.setTimeout(240_000);
    const page = goosePage;

    // Choosing Online starts sign-in when the server offers it; cancelling
    // it is the way to the key field.
    await page.getByRole('button', { name: /^Online/ }).click();
    await expect(page.getByText('Your chats stay on this computer.')).toBeVisible();
    if (await page.getByText("This Otari doesn't offer sign-in for apps", { exact: false }).count()) {
      await expect(page.getByRole('button', { name: 'Connect', exact: true })).toHaveCount(0);
    } else {
      await page.getByRole('button', { name: 'Cancel' }).click();
      await page.getByRole('button', { name: 'More options' }).click();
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
