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
    await expect(page.getByText('Try it', { exact: true })).toBeVisible();

    // Targeted by testid rather than accessible name, so a change of label
    // cannot make the loop silently find nothing.
    const runButtons = page.getByTestId('btn-run-scenario');
    const count = await runButtons.count();
    expect(count).toBeGreaterThan(0);

    for (let i = 0; i < count; i++) {
      await runButtons.nth(i).click();
      // The overview must stay mounted through the swap from the previous run
      // to the new one, and show the new run's result inline with a way into
      // its full record.
      const result = page.getByTestId('try-result');
      await expect(result).toBeVisible();
      await expect(result.getByRole('button', { name: /open run/i })).toBeVisible();
    }

    // The run view itself — where the attempt-selection crash lived — must
    // survive a new run replacing the one it is showing.
    await page.getByTestId('try-result').getByRole('button', { name: /open run/i }).click();
    await expect(page.getByText(/Run summary|Running now/).first()).toBeVisible();
    await expect(page.getByText(/detail/i).first()).toBeVisible();
    await page.getByRole('button', { name: 'Run again' }).click();
    await expect(page.getByText(/Run summary|Running now/).first()).toBeVisible();
    await expect(page.getByText(/detail/i).first()).toBeVisible();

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
