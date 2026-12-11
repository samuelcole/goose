import { test, expect } from './fixtures';

// Skink's first launch (distro/otari.md), on the fixture's throwaway profile.
// Needs no model, network or account: nothing here completes a sign-in.

test.describe('Skink onboarding', () => {
  test('a first launch welcomes you to Skink with its own logo and three plain choices', async ({
    goosePage: page,
  }) => {
    await expect(page.getByRole('heading', { name: 'Welcome to Skink' })).toBeVisible();
    await expect(page.getByTestId('skink-logo')).toBeVisible();
    await expect(page.getByText(/exploratory prototype/)).toBeVisible();
    await expect(page.getByRole('button', { name: /^Online/ })).toBeVisible();
    await expect(page.getByRole('button', { name: /^On this computer/ })).toBeVisible();
    await expect(page.getByRole('button', { name: /^Your account/ })).toBeVisible();
    await expect(page.getByText(/gateway/)).toHaveCount(0);
    await expect(page.locator('[data-testid="chat-input"]')).toHaveCount(0);
  });

  test('the welcome stays on screen after choosing', async ({ goosePage: page }) => {
    await page.getByRole('button', { name: /^Your account/ }).click();
    await expect(page.getByRole('button', { name: 'More options' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Welcome to Skink' })).toBeVisible();
    await expect(page.getByTestId('skink-logo')).toBeVisible();
  });

  test("More options under Your account lists goose's providers", async ({ goosePage: page }) => {
    await page.getByRole('button', { name: /^Your account/ }).click();
    const more = page.getByRole('button', { name: 'More options' });
    await expect(more).toHaveCSS('cursor', 'pointer');
    await more.click();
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

    test('the new-chat screen offers a few things to try, Tale first', async ({ goosePage: page }) => {
      const tryThese = page.getByTestId('try-these');
      await expect(tryThese.getByRole('heading', { name: 'Try these' })).toBeVisible();
      await expect(tryThese.getByRole('button').first()).toContainText('tale.fyi');
    });
  });
});
