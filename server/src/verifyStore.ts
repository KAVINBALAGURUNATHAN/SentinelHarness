/**
 * Contract test for the two audit stores.
 *
 * SQLite is primary; JSONL is the contingency for a judging laptop with no
 * prebuilt better-sqlite3 binary. That contingency was never exercised, so the
 * two implementations had silently drifted — JSONL returned every intervention
 * oldest-first with no limit while SQLite returned the newest 200, meaning a
 * demo on the fallback path would have rendered the audit log backwards.
 *
 * Run via `npm run verify:store`, which drives both stores in separate
 * processes against a scratch SENTINEL_DATA_DIR.
 */
import { auditStore } from './db.js';
import type { Intervention, Run } from './types.js';

const expected = process.env.SENTINEL_STORE === 'jsonl' ? 'jsonl' : 'sqlite';
let failures = 0;

function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`);
  if (!ok) failures++;
}

check(`store is ${expected}`, auditStore.kind === expected, `got ${auditStore.kind}`);

const stamp = Date.now();
const runId = `test-${stamp}`;

const run: Run = {
  id: runId,
  agentName: 'store-contract',
  scenario: 'store_test',
  task: 'verify the store contract',
  status: 'healed',
  startedAt: stamp,
  endedAt: stamp + 5,
  attempts: [],
  interventions: [],
};

const before = auditStore.stats();
auditStore.saveRun(run);

// Three interventions written out of order, so ordering is actually tested
// rather than accidentally satisfied by insertion order.
const mk = (n: number, ts: number): Intervention => ({
  id: `${runId}-i${n}`,
  runId,
  attemptIndex: 0,
  ts,
  type: 'isolate',
  severity: 'isolate',
  reason: `intervention ${n}`,
  snapshot: { n },
});
auditStore.saveIntervention(mk(2, stamp + 200));
auditStore.saveIntervention(mk(1, stamp + 100));
auditStore.saveIntervention(mk(3, stamp + 300));

const after = auditStore.stats();
check('stats counts the new run', after.runs === before.runs + 1,
  `${before.runs} -> ${after.runs}`);
check('stats counts new interventions', after.interventions === before.interventions + 3,
  `${before.interventions} -> ${after.interventions}`);
check('stats groups by status', (after.byStatus.healed ?? 0) > (before.byStatus.healed ?? 0));

const fetched = auditStore.getRun(runId);
check('getRun round-trips', !!fetched && fetched.id === runId && fetched.status === 'healed');

const listed = auditStore.listRuns(10);
check('listRuns returns newest first',
  listed.length > 0 && listed.every((r, i) => i === 0 || listed[i - 1]!.startedAt >= r.startedAt));
check('listRuns respects its limit', auditStore.listRuns(2).length <= 2);

// Per-run view: chronological, so a run reads top-to-bottom as it happened.
const forRun = auditStore.listInterventions(runId);
check('per-run interventions are complete', forRun.length === 3, `got ${forRun.length}`);
check('per-run interventions are oldest-first',
  forRun.every((x, i) => i === 0 || forRun[i - 1]!.ts <= x.ts),
  forRun.map((x) => x.reason.slice(-1)).join(','));
check('snapshot survives the round trip',
  JSON.stringify(forRun[0]?.snapshot) === JSON.stringify({ n: 1 }),
  JSON.stringify(forRun[0]?.snapshot));

// Global view: newest first, because the console shows a reverse-chronological
// feed. This is the assertion the two stores used to disagree on.
const global = auditStore.listInterventions(undefined, 50);
check('global interventions are newest-first',
  global.every((x, i) => i === 0 || global[i - 1]!.ts >= x.ts));
check('global interventions respect the limit',
  auditStore.listInterventions(undefined, 2).length === 2,
  `got ${auditStore.listInterventions(undefined, 2).length}`);

console.log(`\n${failures ? `${failures} FAILED` : 'all store contract checks passed'} (${auditStore.kind})`);
process.exit(failures ? 1 : 0);
