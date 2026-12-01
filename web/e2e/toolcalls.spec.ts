import { expect, test } from '@playwright/test';

/**
 * Tool-call inspector — policy checks.
 *
 * The panel previously reported every gate after a failure as passed, and kept
 * affirmative wording on the gate that failed: a refused call showed a cross
 * beside "Tool is on the allowlist". Both are claims the harness never made.
 */
test('policy checks never claim a gate passed when it did not run', async ({
  page,
}) => {
  await page.goto('/#/calls');
  await page.getByRole('button', { name: 'Refused', exact: true }).click();
  await expect
    .poll(async () => page.locator('[data-testid^="calls-row-"], tbody tr').count())
    .toBeGreaterThan(0);

  await page.getByRole('button', { name: /policy checks/i }).click();

  const items = page.locator('main li');
  await expect(items.first()).toBeVisible();
  const text = (await items.allInnerTexts()).join('\n');

  // The failing gate must read in the negative, and carry its evidence.
  // An irreversible call held for approval is refused too, in its own words.
  expect(text).toMatch(
    /NOT on the allowlist|does NOT exist|Refused as|Exceeded the|held for human approval|Refused: run paused/,
  );

  // Gates after the failure must be marked unevaluated, never ticked.
  if (text.includes('Not evaluated')) {
    expect(text).toContain('Call was refused before execution');
  }

  // A refused call must never present an affirmative claim with a cross.
  const contradiction =
    /✕[^\n]*\n?\s*(Tool is on the allowlist|Within call budget|Tool exists in registry)/;
  expect(text).not.toMatch(contradiction);
});
