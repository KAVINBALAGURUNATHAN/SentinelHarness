import { expect, test } from '@playwright/test';

/**
 * Overview — the demo path.
 *
 * This exists because of a real regression: auto-selecting an attempt left the
 * selection holding an id from the *previous* run for one render after a new
 * run started. The lookup returned undefined, a non-null assertion turned that
 * into a crash, and the entire run view unmounted — so clicking Run appeared
 * to kill the page. Every button on this screen is now clicked in sequence.
 */
test.describe('overview', () => {
  test('each scenario button starts a run without crashing the view', async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e)));

    await page.goto('/#/overview');
    await expect(page.getByText('Current run')).toBeVisible();

    // Targeted by testid rather than accessible name: the buttons carry a
    // keyboard-shortcut hint, so their name is "Run ⌘1" and an exact-name
    // match silently found nothing.
    const runButtons = page.getByTestId('btn-run-scenario');
    const count = await runButtons.count();
    expect(count).toBeGreaterThan(0);

    for (let i = 0; i < count; i++) {
      await runButtons.nth(i).click();
      // The run view must still be mounted, and the attempt panel populated,
      // through the swap from the previous run to the new one.
      await expect(page.getByText('Current run')).toBeVisible();
      await expect(page.getByText(/detail/i).first()).toBeVisible();
    }

    expect(errors, `page errors: ${errors.join(' | ')}`).toHaveLength(0);
  });

  test('the KPI counters show the real totals on first paint', async ({ page }) => {
    await page.goto('/#/overview');
    const runs = page.locator('main .tnum').first();
    await expect(runs).not.toHaveText('0');
    // Whatever it shows must be a settled number, not a tween frame.
    const first = await runs.textContent();
    await page.waitForTimeout(1500);
    expect(await runs.textContent()).toBe(first);
  });
});
