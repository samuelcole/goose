import { test, expect } from './fixtures';

// Skink's first launch (distro/otari.md), on the fixture's throwaway profile.
// Needs no model, network or account: nothing here completes a sign-in.

test.describe('Skink onboarding', () => {
  test('a first launch welcomes you to Skink, with Otari as the default path', async ({
    goosePage: page,
  }) => {
    await expect(page.getByRole('heading', { name: 'Welcome to Skink' })).toBeVisible();
    await expect(page.getByText('Use Otari', { exact: true })).toBeVisible();
    await expect(page.getByText('Connect to a Provider', { exact: true })).toBeVisible();
    await expect(page.getByText(/^(Connect|Use an API key instead)$/).first()).toBeVisible();
    await expect(page.locator('[data-testid="chat-input"]')).toHaveCount(0);
  });

  test("choosing your own provider lists goose's providers", async ({ goosePage: page }) => {
    await page.getByText('Connect to a Provider', { exact: true }).click();
    // The picker takes focus when it opens.
    await expect(page.getByText('Select a provider', { exact: true })).toBeVisible();
    await page.keyboard.type('Anthropic');
    await expect(page.getByRole('option', { name: /Anthropic/ }).first()).toBeVisible();
  });

  test.describe('with a provider already configured', () => {
    test.use({ gooseConfig: 'GOOSE_PROVIDER: ollama\nGOOSE_MODEL: e2e-unused\n' });

    test('skips onboarding and opens a chat', async ({ goosePage: page }) => {
      await expect(page.locator('[data-testid="chat-input"]')).toBeVisible();
      await expect(page.getByRole('heading', { name: 'Welcome to Skink' })).toHaveCount(0);
    });
  });
});
