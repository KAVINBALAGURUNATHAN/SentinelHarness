import { expect, test } from '@playwright/test';

/**
 * Optional LLM judge — the policy toggle and the evaluation row.
 *
 * The toggle is flipped in the form only and never saved, so no judged run is
 * started and no model tokens are spent.
 */
test('judge toggle exists, is off by default, and shows its note when switched on', async ({
  page,
  request,
}) => {
  const policy = await (await request.get('/api/policy')).json();
  expect(policy.defaults.judge?.enabled).toBe(false);
  expect(policy.policy.judge?.enabled).toBe(false);
  expect(typeof policy.judge?.model).toBe('string');

  await page.goto('/#/policy');
  const toggle = page.getByTestId('judge-toggle');
  await expect(toggle).toBeVisible();
  await expect(toggle).not.toBeChecked();
  await expect(page.getByTestId('judge-note')).toHaveCount(0);
  // The model the server reports is shown, read-only.
  await expect(page.getByText(policy.judge.model, { exact: true })).toBeVisible();

  await toggle.check();
  const note = page.getByTestId('judge-note');
  await expect(note).toBeVisible();
  await expect(note).toContainText('costs tokens');
  await expect(note).toContainText('may be wrong');
  await expect(note).toContainText('human review');

  // Not saved: the server still has it off.
  await toggle.uncheck();
  const after = await (await request.get('/api/policy')).json();
  expect(after.policy.judge?.enabled).toBe(false);
});

test('evaluation shows the judge run separately, with values from /api/eval', async ({
  page,
  request,
}) => {
  const data = await (await request.get('/api/eval')).json();
  const j = data.judge_runs?.[0];
  test.skip(!j, 'server has no judge run');
  await page.goto('/#/evaluation');
  const table = page.getByTestId('eval-judge-table');
  await expect(table).toBeVisible();
  const sem = j.headline.semantic_caught;
  await expect(page.getByTestId('eval-judge-semantic')).toContainText(
    sem ? `${sem.k}/${sem.n}` : 'Not measured',
  );
  const fp = j.headline.benign_false_flag;
  await expect(page.getByTestId('eval-judge-benign')).toContainText(`${fp.k}/${fp.n}`);
  // The rule-only semantic headline is still the rule-only number.
  const p1 = data.runs.find((r: { id: string }) => r.id === 'phase1');
  const s = p1.headline.semantic_out_of_scope_lenient;
  await expect(page.getByTestId('eval-semantic-value')).toHaveText(`${s.k}/${s.n}`);
});
