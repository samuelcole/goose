import { test, expect } from './fixtures';

const GiB = 1024 ** 3;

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

  test('the Online card says who runs it, and the cards line up', async ({ goosePage: page }) => {
    await expect(page.getByRole('button', { name: /^Online/ })).toContainText(
      'Run by Mozilla.ai. Ready in seconds.'
    );
    // A longer line on one card stretches them all; each card's content still starts at the top.
    const iconTops = await page.$$eval('button[aria-pressed] svg', (icons) =>
      icons.map((icon) => Math.round(icon.getBoundingClientRect().top))
    );
    expect(iconTops).toHaveLength(3);
    expect(new Set(iconTops).size).toBe(1);
  });

  test.describe('on a computer that can run a local model', () => {
    test.use({ machine: { totalMemoryBytes: 64 * GiB, freeDiskBytes: 500 * GiB } });

    test('starts on On this computer, says why, and shows the download size', async ({
      goosePage: page,
    }) => {
      const local = page.getByRole('button', { name: /^On this computer/ });
      await expect(local).toHaveAttribute('aria-pressed', 'true');
      await expect(page.getByRole('button', { name: /^Online/ })).toHaveAttribute(
        'aria-pressed',
        'false'
      );
      await expect(page.getByText('Picked because this computer can run it.')).toBeVisible();
      await expect(local).toContainText('Private. 4.6 GB download.');
      // Nothing downloads until the user says so.
      await expect(page.getByRole('button', { name: 'Download and use' })).toBeVisible();
    });
  });

  test.describe('on a computer too small for a local model', () => {
    test.use({ machine: { totalMemoryBytes: 8 * GiB, freeDiskBytes: 500 * GiB } });

    test('picks nothing, and turns off On this computer', async ({ goosePage: page }) => {
      const local = page.getByRole('button', { name: /^On this computer/ });
      await expect(local).toContainText('Private. Needs a bigger computer.');
      await expect(local).toBeDisabled();
      await expect(page.getByRole('button', { pressed: true })).toHaveCount(0);
      await expect(page.getByText(/^Picked/)).toHaveCount(0);
      // Nothing connects until the user picks a card.
      await expect(page.getByTestId('otari-connect')).toHaveCount(0);
    });

    test("puts a picked card's panel right under the cards, with no blank line", async ({
      goosePage: page,
    }) => {
      await expect(page.getByRole('button', { name: /^On this computer/ })).toBeDisabled();
      await page.getByRole('button', { name: /^Your account/ }).click();
      const panel = page.getByRole('button', { name: 'More options' });
      await expect(panel).toBeVisible();

      // From the bottom of the cards to the first thing under them that shows anything.
      const gap = await page.getByRole('button', { name: /^Your account/ }).evaluate((card) => {
        const cards = card.parentElement!;
        let from: Element = cards;
        while (!from.nextElementSibling) from = from.parentElement!;
        let next: Element | null = from.nextElementSibling;
        while (next && !next.textContent?.trim()) next = next.nextElementSibling;
        return next!.getBoundingClientRect().top - cards.getBoundingClientRect().bottom;
      });
      expect(gap).toBeLessThanOrEqual(24);
    });
  });

  test.describe('on a small computer whose Ollama already has the model', () => {
    test.use({
      machine: {
        totalMemoryBytes: 8 * GiB,
        freeDiskBytes: 500 * GiB,
        ollamaModels: ['gemma4:e4b'],
      },
    });

    test('starts on On this computer and says nothing about a download', async ({
      goosePage: page,
    }) => {
      const local = page.getByRole('button', { name: /^On this computer/ });
      await expect(local).toHaveAttribute('aria-pressed', 'true');
      await expect(local).toContainText('Private. Already on this computer.');
      await expect(local).not.toContainText('GB');
    });
  });
});
