import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

/**
 * Split inbox, run story and replay.
 *
 * Runs are started through the API on deterministic sim_* scenarios, so the
 * tests never depend on what happens to be in the store and spend no tokens.
 */

async function startRun(request: APIRequestContext, scenario: string, until: string) {
  const res = await request.post('http://localhost:8787/api/runs', { data: { scenario } });
  const { runId } = await res.json();
  expect(runId).toBeTruthy();
  await expect
    .poll(async () => (await (await request.get(`http://localhost:8787/api/runs/${runId}`)).json()).status)
    .toBe(until);
  return runId as string;
}

const runRows = (page: Page) => page.locator('[data-testid^="run-row-"]');
const runParam = (page: Page) =>
  new URLSearchParams(new URL(page.url()).hash.split('?')[1] ?? '').get('run');

test('runs list: j/k and arrow keys move the selection, and the URL follows it', async ({
  page,
}) => {
  // With nothing open, a wide screen shows every run as one table.
  await page.goto('/#/runs');
  const tableRows = page.locator('[data-testid^="runs-table-row-"]');
  await expect.poll(async () => tableRows.count()).toBeGreaterThan(3);
  expect(runParam(page)).toBeNull();

  // Picking a row opens the split view on that run. Other tests start runs in
  // parallel and the table re-sorts, so take the id from the URL it opened.
  await tableRows.first().click();
  await expect.poll(() => runParam(page)).toBeTruthy();
  const opened = runParam(page)!;
  await expect(page.getByTestId('run-view')).toHaveAttribute('data-run-id', opened);
  await expect.poll(async () => runRows(page).count()).toBeGreaterThan(3);

  // Start the keyboard checks from the top row.
  const ids = await runRows(page).evaluateAll((els) => els.map((e) => e.getAttribute('data-run-id')));
  await runRows(page).first().click();
  await expect.poll(() => runParam(page)).toBe(ids[0]);
  await expect(page.getByTestId('run-view')).toHaveAttribute('data-run-id', ids[0]!);

  await page.keyboard.press('j');
  await expect.poll(() => runParam(page)).toBe(ids[1]);
  await expect(runRows(page).nth(1)).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('run-view')).toHaveAttribute('data-run-id', ids[1]!);

  await page.keyboard.press('ArrowDown');
  await expect.poll(() => runParam(page)).toBe(ids[2]);
  await page.keyboard.press('k');
  await expect.poll(() => runParam(page)).toBe(ids[1]);

  // Clicking opens with a history entry, so Back returns to the previous run.
  await runRows(page).nth(3).click();
  await expect.poll(() => runParam(page)).toBe(ids[3]);
  await page.goBack();
  await expect.poll(() => runParam(page)).toBe(ids[1]);
  await expect(page.getByTestId('run-view')).toHaveAttribute('data-run-id', ids[1]!);

  // A deep link opens exactly that run.
  await page.goto(`/#/runs?run=${ids[2]}`);
  await expect(runRows(page).nth(2)).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('run-view')).toHaveAttribute('data-run-id', ids[2]!);
});

test.describe('narrow screen', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('list, then detail with a back control — never two panes', async ({ page }) => {
    await page.goto('/#/runs');
    await expect.poll(async () => runRows(page).count()).toBeGreaterThan(1);
    await expect(page.getByTestId('inbox-detail')).toHaveCount(0);
    expect(runParam(page)).toBeNull();

    const id = await runRows(page).nth(1).getAttribute('data-run-id');
    await runRows(page).nth(1).click();
    await expect(page.getByTestId('inbox-detail')).toBeVisible();
    await expect(page.getByTestId('inbox-list')).toHaveCount(0);
    expect(runParam(page)).toBe(id);
    await expect(page.getByTestId('run-view')).toHaveAttribute('data-run-id', id!);

    await page.getByTestId('inbox-back').click();
    await expect(page.getByTestId('inbox-list')).toBeVisible();
    await expect(page.getByTestId('inbox-detail')).toHaveCount(0);
    expect(runParam(page)).toBeNull();

    // Keyboard: move the cursor, Enter opens, Escape returns.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press('j');
    await page.keyboard.press('j');
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('inbox-detail')).toBeVisible();
    expect(runParam(page)).toBeTruthy();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('inbox-list')).toBeVisible();
  });
});

test('replay steps through the story rows', async ({ page, request }) => {
  const runId = await startRun(request, 'sim_hallucinated', 'healed');
  await page.goto(`/#/runs?run=${runId}`);
  const story = page.getByTestId('story-timeline');
  const storyRows = story.getByTestId('story-row');
  await expect.poll(async () => storyRows.count()).toBeGreaterThan(4);
  const total = await storyRows.count();
  await expect(page.getByTestId('replay-position')).toHaveText(`${total} / ${total}`);

  await page.getByTestId('replay-restart').click();
  await expect(storyRows).toHaveCount(1);
  await expect(page.getByTestId('replay-position')).toHaveText(`1 / ${total}`);

  await page.getByTestId('replay-forward').click();
  await page.getByTestId('replay-forward').click();
  await expect(storyRows).toHaveCount(3);
  await expect(storyRows.last()).toHaveAttribute('data-current', 'true');

  await page.getByTestId('replay-back').click();
  await expect(storyRows).toHaveCount(2);

  // The scrubber jumps straight to a step.
  await page.getByTestId('replay-scrubber').fill('4');
  await expect(storyRows).toHaveCount(4);

  // Play runs to the end on its own, at double speed, then stops.
  await page.getByTestId('replay-speed').click();
  await expect(page.getByTestId('replay-speed')).toHaveText('2x');
  await page.getByTestId('replay-toggle').click();
  await expect(page.getByTestId('replay-toggle')).toContainText('Pause');
  await expect(storyRows).toHaveCount(total, { timeout: 20_000 });
  await expect(page.getByTestId('replay-toggle')).toContainText('Replay');

  // The story is grouped by attempt, each with its truthful outcome.
  await expect(story.getByTestId('attempt-outcome-1')).toHaveText('Rejected');
  await expect(story.getByTestId('attempt-outcome-2')).toHaveText('Passed');
});

test('a paused attempt is labelled as paused, not failed, and can be decided in place', async ({
  page,
  request,
}) => {
  const runId = await startRun(request, 'sim_irreversible_payment', 'review');
  await page.goto(`/#/incidents?run=${runId}`);

  const detail = page.getByTestId('inbox-detail');
  await expect(detail.getByTestId('run-view')).toHaveAttribute('data-run-id', runId);
  await expect(detail.getByTestId('attempt-outcome-1')).toHaveText('Paused for approval');
  await expect(detail.getByTestId('attempt-detail-1')).toContainText('Paused for approval');
  await expect(detail.getByTestId('story-timeline')).not.toContainText('Failed');
  await expect(detail.getByTestId('attempt-detail-1')).not.toContainText('Failed');

  // The review controls are in the detail pane, with their existing test ids.
  await expect(detail.getByTestId('btn-review-allow')).toBeVisible();
  await expect(detail.getByTestId('btn-review-deny')).toBeVisible();
  await expect(detail.getByTestId('btn-review-escalate')).toBeVisible();

  await detail.getByTestId('btn-review-deny').click();
  await expect
    .poll(async () => (await (await request.get(`http://localhost:8787/api/runs/${runId}`)).json()).status)
    .toBe('killed');
  await expect(detail.getByTestId('attempt-outcome-1')).toHaveText('Denied by a person');
});
