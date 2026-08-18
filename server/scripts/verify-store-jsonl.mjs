/**
 * `npm run verify:store` in full: the same contract against both stores.
 *
 * Each store is checked in its own process because the implementation is chosen
 * once at module load, and both run against a scratch data directory — the
 * fixtures are fake runs, and writing them into the real store put invented
 * numbers into the console's headline counts.
 *
 * A .mjs launcher rather than an npm script chain because inline env vars
 * (`SENTINEL_STORE=jsonl tsx ...`) are not portable to Windows shells.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-store-'));
let failed = 0;

for (const kind of ['sqlite', 'jsonl']) {
  const dir = path.join(scratch, kind);
  fs.mkdirSync(dir, { recursive: true });
  const r = spawnSync('npx', ['tsx', 'src/verifyStore.ts'], {
    stdio: 'inherit',
    env: { ...process.env, SENTINEL_STORE: kind, SENTINEL_DATA_DIR: dir },
    shell: process.platform === 'win32',
  });
  if (r.status !== 0) failed++;
}

fs.rmSync(scratch, { recursive: true, force: true });
process.exit(failed ? 1 : 0);
