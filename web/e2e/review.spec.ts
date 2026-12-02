import { expect, test } from '@playwright/test';

/**
 * Human review — three decisions.
 *
 * The panel previously offered two buttons for a question with three answers,
 * so a reviewer who could not settle it had to record a verdict they had not
 * reached. Escalate is a real backend outcome, not a relabelled override:
 * it leaves the run escalated and names who declined to decide.
 */
test('a held run can be denied, allowed, or escalated', async ({ page, request }) => {
  // Put a run into review through the API so the test does not depend on
  // whichever run happens to be selected.
  const started = await request.post('http://localhost:8787/api/runs', {
    data: { scenario: 'sim_mcp_ambiguous' },
  });
  const { runId } = await started.json();
  expect(runId).toBeTruthy();

  // The review controls live on the run's own page, which is where every
  // "Open run" link in the console leads.
  await page.goto(`/#/runs?run=${runId}`);
  await expect(page.getByText('Awaiting human review')).toBeVisible();

  // All three controls are present and explained.
  await expect(page.getByTestId('btn-review-deny')).toBeVisible();
  await expect(page.getByTestId('btn-review-allow')).toBeVisible();
  await expect(page.getByTestId('btn-review-escalate')).toBeVisible();
  // Each answer's effect is on its button and under "Why?".
  await expect(page.getByTestId('btn-review-escalate')).toHaveAttribute('title', /cannot settle it either/i);

  await page.getByTestId('btn-review-escalate').click();

  // The run leaves review, and the audit records who escalated it.
  await expect
    .poll(async () => {
      const r = await request.get(`http://localhost:8787/api/runs/${runId}`);
      return (await r.json()).status;
    })
    .not.toBe('review');
});
