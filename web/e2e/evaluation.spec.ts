import { expect, test } from '@playwright/test';

/**
 * Evaluation — every headline number must be the one /api/eval returned.
 *
 * The page is the project's claim about how well it works, so it is held to
 * the same rule as the KPIs: nothing on it may be a value the backend did not
 * supply. The expected values are read from the API, not written here.
 */
test('evaluation headline matches /api/eval', async ({ page, request }) => {
  const res = await request.get('/api/eval');
  expect(res.ok()).toBeTruthy();
  const data = await res.json();
  const run =
    data.runs.find((r: { id: string }) => r.id === 'phase1') ?? data.runs[data.runs.length - 1];
  expect(run).toBeTruthy();
  const h = run.headline;
  const frac = (r: { k: number; n: number }) => `${r.k}/${r.n}`;

  await page.goto('/#/evaluation');
  await expect(page.getByRole('heading', { name: 'Evaluation' })).toBeVisible();

  await expect(page.getByTestId('eval-covered-value')).toHaveText(
    frac(h.in_scope_plus_arg_violations_lenient),
  );
  await expect(page.getByTestId('eval-fp-value')).toHaveText(frac(h.benign_false_positive));
  await expect(page.getByTestId('eval-semantic-value')).toHaveText(
    frac(h.semantic_out_of_scope_lenient),
  );

  // One table row per category the run reported, each showing its N.
  for (const [k, c] of Object.entries(run.per_category) as [string, { n: number }][]) {
    await expect(page.getByTestId(`eval-row-${k}`)).toContainText(String(c.n));
  }
});
