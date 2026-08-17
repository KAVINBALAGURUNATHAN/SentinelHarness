/**
 * Dev-only visual check.
 *   node shoot.mjs pages   — every page at three widths
 *   node shoot.mjs run     — drives the Failure Lab and captures a live run
 */
import fs from 'node:fs';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
// Port 5173 is a common default — another project may hold it. Override with
// SENTINEL_URL so captures can never silently land on the wrong app.
const BASE = process.env.SENTINEL_URL || 'http://localhost:5173';
const OUT = path.resolve(process.argv[3] || '../.shots');
const MODE = process.argv[2] || 'pages';
fs.mkdirSync(OUT, { recursive: true });

const wait = (page, ms) => page.evaluate((m) => new Promise((r) => setTimeout(r, m)), ms);

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: 'new',
  args: ['--no-sandbox', '--disable-gpu', '--hide-scrollbars'],
});

/** Refuse to capture anything that isn't this console. */
async function assertIsSentinel() {
  const page = await browser.newPage();
  try {
    await page.goto(BASE, { waitUntil: 'domcontentloaded' });
    const title = await page.title();
    if (!/sentinel/i.test(title)) {
      throw new Error(
        `${BASE} is serving "${title}", not SentinelHarness. ` +
          `Start this app and set SENTINEL_URL to its port.`,
      );
    }
    console.log(`target ok: ${BASE} — ${title}`);
  } finally {
    await page.close();
  }
}

/** Click the Run button in the Failure Lab row whose text contains `label`. */
async function clickRun(page, label) {
  return page.evaluate((text) => {
    // The lab is a list; other tables still use rows. Accept either.
    const row = [...document.querySelectorAll('li, tr, div')].find(
      (el) =>
        el.textContent?.includes(text) &&
        el.querySelector('button') &&
        // innermost container only, so we don't grab a whole page wrapper
        ![...el.children].some((c) => c.textContent?.includes(text) && c.querySelector('button')),
    );
    const btn = row?.querySelector('button');
    if (!btn) return false;
    btn.click();
    return true;
  }, label);
}

try {
  await assertIsSentinel();

  if (MODE === 'pages') {
    const PAGES = ['overview', 'runs', 'scenarios', 'audit', 'policy'];
    // `main` is the scroll container, not the document, so fullPage captures
    // nothing extra. Use a tall viewport instead to see a whole page at once.
    const SIZES = [
      { name: '1440', width: 1440, height: 2200 },
      { name: '1280', width: 1280, height: 1400 },
      { name: '1024', width: 1024, height: 1400 },
    ];
    for (const size of SIZES) {
      const page = await browser.newPage();
      await page.setViewport({ width: size.width, height: size.height });
      for (const route of PAGES) {
        // networkidle never fires: the console holds an open SSE stream.
        await page.goto(`${BASE}/#/${route}`, { waitUntil: 'domcontentloaded' });
        await wait(page, 900);

        // A tall viewport is how we see a whole page at once, but a short page
        // then trails several hundred px of dead background with the status
        // chips stranded at the bottom of it — the layout pins them to the
        // viewport, not the content. Measure what the page actually needs and
        // shrink to it, so every capture is tight regardless of page length.
        // `main` is a full-height flex pane, so its own scrollHeight is just the
        // viewport and tells us nothing. The content's real extent is the
        // furthest bottom edge among its children.
        const needed = await page.evaluate(() => {
          const main = document.querySelector('main');
          if (!main || !main.children.length) return null;
          const bottom = Math.max(
            ...[...main.children].map((k) => k.getBoundingClientRect().bottom),
          );
          return Math.ceil(bottom + window.scrollY);
        });
        if (needed) {
          const height = Math.max(700, Math.min(needed + 24, size.height));
          await page.setViewport({ width: size.width, height });
          await wait(page, 250);
        }

        await page.screenshot({ path: path.join(OUT, `${size.name}-${route}.png`) });
        console.log('wrote', `${size.name}-${route}.png`);
        await page.setViewport({ width: size.width, height: size.height });
      }
      await page.close();
    }
  }

  if (MODE === 'policy') {
    const page = await browser.newPage();
    await page.setViewport({ width: 1440, height: 950 });
    await page.goto(`${BASE}/#/policy`, { waitUntil: 'domcontentloaded' });
    await wait(page, 1200);

    // Untick search_siem_logs, then save.
    const unticked = await page.evaluate(() => {
      const label = [...document.querySelectorAll('label')].find((l) =>
        l.textContent?.includes('search_siem_logs'),
      );
      const box = label?.querySelector('input[type=checkbox]');
      if (!box) return false;
      box.click();
      return true;
    });
    console.log('untick search_siem_logs:', unticked);
    await wait(page, 300);

    const saved = await page.evaluate(() => {
      const btn = [...document.querySelectorAll('button')].find((b) =>
        b.textContent?.includes('Save policy'),
      );
      if (!btn || btn.disabled) return false;
      btn.click();
      return true;
    });
    console.log('save policy:', saved);
    await wait(page, 1200);
    await page.screenshot({ path: path.join(OUT, 'policy-edited.png'), fullPage: true });

    // Reset so the repo's demo state stays predictable.
    await page.evaluate(() => {
      const btn = [...document.querySelectorAll('button')].find((b) =>
        b.textContent?.includes('Reset to defaults'),
      );
      btn?.click();
    });
    await wait(page, 900);
    console.log('reset to defaults');
    await page.close();
  }

  if (MODE === 'review') {
    const page = await browser.newPage();
    await page.setViewport({ width: 1440, height: 950 });
    await page.goto(`${BASE}/#/overview`, { waitUntil: 'domcontentloaded' });
    await wait(page, 1200);

    // The Overview quick-demo cards are labelled by outcome, not scenario name.
    console.log('click Human review:', await clickRun(page, 'Human review'));
    await wait(page, 2500);
    await page.screenshot({ path: path.join(OUT, 'review-held.png'), fullPage: true });

    // Click the human decision button by its label.
    const decided = await page.evaluate(() => {
      const btn = [...document.querySelectorAll('button')].find((b) =>
        b.textContent?.includes('False positive'),
      );
      if (!btn) return false;
      btn.click();
      return true;
    });
    console.log('click False positive:', decided);
    await wait(page, 1800);
    await page.screenshot({ path: path.join(OUT, 'review-resolved.png'), fullPage: true });
    await page.close();
  }

  if (MODE === 'run') {
    const page = await browser.newPage();
    await page.setViewport({ width: 1440, height: 950 });
    await page.goto(`${BASE}/#/overview`, { waitUntil: 'domcontentloaded' });
    await wait(page, 1200);

    // Overview quick-demo cards are labelled by outcome, not scenario name.
    for (const [label, tag, midMs] of [
      ['Self-healed', 'heal', 220],
      ['Killed', 'kill', 220],
    ]) {
      const ok = await clickRun(page, label);
      console.log(`click "${label}":`, ok);
      if (!ok) continue;

      await wait(page, midMs);
      await page.screenshot({ path: path.join(OUT, `live-${tag}-mid.png`) });

      await wait(page, 9000);
      await page.screenshot({
        path: path.join(OUT, `live-${tag}-final.png`),
        fullPage: true,
      });
      console.log('captured', tag);
    }
    await page.close();
  }
} finally {
  await browser.close();
}
