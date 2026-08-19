import { defineConfig, devices } from '@playwright/test';

/**
 * End-to-end configuration.
 *
 * Uses the Chrome already installed on the machine (`channel: 'chrome'`) rather
 * than Playwright's downloaded browsers, so `npx playwright install` is not a
 * prerequisite — the suite runs on a fresh clone as long as Chrome is present.
 *
 * The tests drive the real console against the real runtime. They assert on
 * behaviour that must hold for any data (filtering narrows, search matches,
 * a row expands), never on counts that depend on what happens to be in the
 * audit store.
 */
export default defineConfig({
  testDir: './e2e',
  timeout: 30_000,
  expect: { timeout: 7_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL: process.env.SENTINEL_URL ?? 'http://localhost:5174',
    trace: 'retain-on-failure',
    ...devices['Desktop Chrome'],
    channel: 'chrome',
  },
});
