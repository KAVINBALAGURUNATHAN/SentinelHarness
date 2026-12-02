import { expect, test } from '@playwright/test';

/**
 * Side-effect safety.
 *
 * Every tool carries a side-effect class, and the console must show the one
 * the server reports — with who declared it — rather than a guess of its own.
 * An irreversible call is never allowed automatically: the preset must come
 * back "Sent to a human" under the new rule, and a run that asks for one must
 * pause, then execute the call exactly once on Allow.
 */
test('policy shows side-effect classes and the irreversible preset escalates', async ({
  page,
  request,
}) => {
  const view = await (await request.get('/api/policy')).json();
  const payment = view.tools.find((t: { name: string }) => t.name === 'send_payment');
  expect(payment.sideEffect).toMatchObject({ sideEffect: 'irreversible', source: 'declared' });

  await page.goto('/#/policy');
  const classes = page.getByTestId('side-effect-classes');
  await expect(classes).toBeVisible();
  await expect(page.getByTestId('side-effect-send_payment')).toContainText('irreversible');
  await expect(page.getByTestId('side-effect-send_payment')).toContainText('declared');
  await expect(page.getByTestId('side-effect-lookup_ip_reputation')).toContainText('read_only');
  await expect(page.getByTestId('side-effect-create_ticket')).toContainText('reversible');
  if (view.tools.some((t: { name: string }) => t.name === 'revoke_session')) {
    // No annotation on the server: classified by name, and marked as a guess.
    await expect(page.getByTestId('side-effect-revoke_session')).toContainText('inferred');
  }
  await expect(page.getByTestId('toggle-irreversible-human')).toBeChecked();
  await expect(page.getByTestId('toggle-retry-after-side-effect')).not.toBeChecked();

  const panel = page.getByTestId('test-tool-call');
  await panel.getByTestId('preset-irreversible').click();
  await expect(panel.getByTestId('ttc-decision')).toHaveText('Sent to a human');
  await expect(panel.getByTestId('ttc-rule')).toHaveText('irreversible_requires_approval');
  await expect(panel.getByTestId('ttc-side-effect')).toContainText('irreversible');
  await expect(panel.getByTestId('ttc-policy-context')).toHaveText(
    'scenario:sim_irreversible_payment',
  );
  await expect(panel.getByTestId('ttc-gate-no_irreversible_effect')).toContainText('failed');

  // A read-only call shows its class too, and passes the side-effect gate.
  await panel.getByTestId('preset-allowed').click();
  await expect(panel.getByTestId('ttc-side-effect')).toContainText('read_only');
  await expect(panel.getByTestId('ttc-gate-no_irreversible_effect')).toContainText('passed');
});

test('an irreversible call pauses the run and Allow executes it once', async ({
  page,
  request,
}) => {
  const started = await request.post('/api/runs', {
    data: { scenario: 'sim_irreversible_payment' },
  });
  const { runId } = await started.json();
  await expect
    .poll(async () => (await (await request.get(`/api/runs/${runId}`)).json()).status)
    .toBe('review');

  await page.goto(`/#/runs?run=${runId}`);
  await expect(page.getByText('Awaiting human review')).toBeVisible();
  await expect(page.getByRole('heading', { name: /cannot be undone/i })).toBeVisible();
  await expect(page.getByTestId('btn-review-allow')).toHaveAttribute('title', /runs once/i);

  await page.getByTestId('btn-review-allow').click();
  await expect
    .poll(async () => (await (await request.get(`/api/runs/${runId}`)).json()).status)
    .toBe('cleared');

  const run = await (await request.get(`/api/runs/${runId}`)).json();
  const decisions = run.interventions.filter((i: { type: string }) => i.type === 'human_decision');
  expect(decisions).toHaveLength(1);
  expect(decisions[0].reason).toMatch(/executed exactly once/);
  // A second Allow is refused: the run is no longer awaiting review.
  const again = await request.post(`/api/runs/${runId}/review`, { data: { decision: 'allow' } });
  expect(again.status()).toBe(409);
});
