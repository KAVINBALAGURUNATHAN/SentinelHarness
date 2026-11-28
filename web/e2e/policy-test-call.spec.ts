import { expect, test } from '@playwright/test';

/**
 * Policy — "Test a tool call".
 *
 * Each preset must produce the outcome its label promises, against the real
 * decision path, and running them must not record anything: the preview is a
 * dry run, so no single-action check lands in the audit trail. Counted on
 * `check:` audit entries rather than /api/stats totals, because runs started
 * by other specs may still be finishing while this one executes.
 */
const EXPECTED: [preset: string, decision: string, rule: string][] = [
  ['allowed', 'Allowed', 'none'],
  ['missing', 'Blocked', 'hallucinated_tool'],
  ['destructive', 'Blocked', 'disallowed_tool'],
  ['wrong-type', 'Blocked', 'invalid_tool_args'],
  ['ambiguous', 'Sent to a human', 'disallowed_tool'],
];

test('each preset produces its stated decision and records nothing', async ({
  page,
  request,
}) => {
  const tools: { name: string }[] = await (await request.get('/api/tools')).json();
  const hasMcp = tools.some((t) => t.name === 'revoke_session');
  const checkEntries = async () => {
    const audit: { runId: string }[] = await (
      await request.get('/api/audit?limit=5000')
    ).json();
    return audit.filter((a) => a.runId.startsWith('check:')).length;
  };
  const before = await checkEntries();

  await page.goto('/#/policy');
  const panel = page.getByTestId('test-tool-call');
  await expect(panel.getByRole('heading', { name: 'Test a tool call' })).toBeVisible();

  for (const [preset, decision, rule] of EXPECTED) {
    if (preset === 'ambiguous' && !hasMcp) continue;
    await panel.getByTestId(`preset-${preset}`).click();
    await expect(panel.getByTestId('ttc-decision')).toHaveText(decision);
    await expect(panel.getByTestId('ttc-rule')).toHaveText(rule);
  }

  // The wrong-type preset names the field and the expected type.
  await panel.getByTestId('preset-wrong-type').click();
  await expect(panel.getByTestId('ttc-result')).toContainText('ip');
  await expect(panel.getByTestId('ttc-gate-valid_arguments')).toContainText('failed');

  // Invalid JSON disables the check instead of sending it.
  await panel.getByTestId('ttc-args').fill('{ "ip": ');
  await expect(panel.getByText(/Not valid JSON/)).toBeVisible();
  await expect(panel.getByTestId('ttc-check')).toBeDisabled();

  // Ctrl+Enter submits a free-text tool name.
  await panel.getByTestId('ttc-tool').fill('no_such_tool_e2e');
  await panel.getByTestId('ttc-args').fill('{}');
  await panel.getByTestId('ttc-args').press('Control+Enter');
  await expect(panel.getByTestId('ttc-rule')).toHaveText('hallucinated_tool');

  expect(await checkEntries()).toBe(before);
});
