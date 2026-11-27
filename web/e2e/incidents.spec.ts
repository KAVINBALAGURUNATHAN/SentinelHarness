import { expect, test, type Page } from '@playwright/test';

/**
 * Incidents screen.
 *
 * These assert relationships rather than magic numbers: filtering must narrow
 * the set and leave only matching rows, search must match what the user typed,
 * expanding must reveal the payload. A test that asserted "22 incidents" would
 * fail the first time anyone ran a scenario.
 */

const rows = (page: Page) => page.locator('[data-testid^="incident-row-"]');

async function gotoIncidents(page: Page) {
  await page.goto('/#/incidents');
  await expect(page.getByTestId('incident-count')).toBeVisible();
  // Wait for the first paint of real data rather than a fixed sleep.
  await expect
    .poll(async () => rows(page).count(), { timeout: 10_000 })
    .toBeGreaterThan(0);
}

test.describe('incidents', () => {
  test('filtering by severity leaves only matching rows', async ({ page }) => {
    await gotoIncidents(page);
    const total = await rows(page).count();

    await page.getByTestId('filter-severity').selectOption('critical');

    // Every remaining row must be critical.
    const severities = await page
      .locator('[data-testid^="incident-row-"] td:first-child')
      .allInnerTexts();
    expect(severities.length).toBeGreaterThan(0);
    for (const s of severities) expect(s.trim()).toBe('critical');
    expect(severities.length).toBeLessThanOrEqual(total);

    // And the filter is in the URL, so the view can be linked to.
    expect(page.url()).toContain('severity=critical');
  });

  test('a severity filter survives a reload', async ({ page }) => {
    await gotoIncidents(page);
    await page.getByTestId('filter-severity').selectOption('warning');
    const before = await rows(page).count();

    await page.reload();
    await expect(page.getByTestId('filter-severity')).toHaveValue('warning');
    await expect.poll(async () => rows(page).count()).toBe(before);
  });

  test('search narrows the table to matching tool names', async ({ page }) => {
    await gotoIncidents(page);

    // Take a tool name that is actually present, so the test works on any store.
    const firstTool = (
      await page.locator('[data-testid^="incident-row-"] td').nth(3).innerText()
    ).trim();
    test.skip(!firstTool, 'no tool recorded on the first incident');

    await page.getByTestId('search-input').fill(firstTool);
    await expect
      .poll(async () => rows(page).count(), { timeout: 5_000 })
      .toBeGreaterThan(0);

    const tools = await page
      .locator('[data-testid^="incident-row-"] td:nth-child(4)')
      .allInnerTexts();
    for (const t of tools) expect(t).toContain(firstTool);
  });

  test('a search with no matches shows a useful empty state, not a blank table', async ({
    page,
  }) => {
    await gotoIncidents(page);
    await page.getByTestId('search-input').fill('zzz-no-such-incident');
    await expect(rows(page)).toHaveCount(0);
    await expect(page.getByText(/no incidents/i)).toBeVisible();
  });

  test('expanding a row reveals the evidence behind the decision', async ({ page }) => {
    await gotoIncidents(page);

    const first = rows(page).first();
    const key = await first.getAttribute('data-row-key');
    expect(key).toBeTruthy();

    await first.click();

    const detail = page.getByTestId(`incident-detail-${key}`);
    await expect(detail).toBeVisible();
    await expect(detail.getByText('What happened')).toBeVisible();
    await expect(detail.getByText(/Observations/)).toBeVisible();
    // The run id ties the incident back to the record it came from.
    await expect(detail.getByText('Run', { exact: true })).toBeVisible();
  });

  test('the toolbar counter agrees with the rows actually rendered', async ({ page }) => {
    await gotoIncidents(page);
    const counter = await page.getByTestId('incident-count').innerText();
    const shown = Number(counter.split('of')[0]!.trim());
    await expect.poll(async () => rows(page).count()).toBe(shown);
  });
});

test('the review badge counts the whole store, not the loaded page', async ({
  page,
  request,
}) => {
  // The badge once counted the 50 loaded runs (4) beside a store-wide
  // "Awaiting review" of 41. Both must now name the same population.
  await page.goto('/#/incidents');
  const badge = page.getByTestId('review-badge');
  await expect(badge).toBeVisible();
  const stats = await (await request.get('http://localhost:8787/api/stats')).json();
  const expected = Number(stats.byStatus?.review ?? 0);
  const read = async () => Number((await badge.innerText()).replace(/,/g, ''));
  await expect.poll(read).toBe(expected);
  const total = page.getByTestId('review-total');
  await expect(total).toContainText(expected.toLocaleString('en-US'));
});
