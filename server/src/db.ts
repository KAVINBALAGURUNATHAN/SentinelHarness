import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Intervention, Run } from './types.js';

/**
 * Persistence for runs + the audit log.
 *
 * SQLite is the primary store. better-sqlite3 is a native module, so if it
 * fails to load (no prebuilt binary / no toolchain on the judging laptop) we
 * transparently fall back to an append-only JSONL file. The audit trail is the
 * part judges will poke at — it must never be the thing that breaks the demo.
 */

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// SENTINEL_DATA_DIR lets the store contract test run against a scratch
// directory. Without it the test wrote its fixtures into the real store, and
// those fake runs then showed up in the console's headline counts.
const DATA_DIR = process.env.SENTINEL_DATA_DIR
  ? path.resolve(process.env.SENTINEL_DATA_DIR)
  : path.resolve(__dirname, '..', 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });

const SQLITE_PATH = path.join(DATA_DIR, 'sentinel.db');
const JSONL_PATH = path.join(DATA_DIR, 'audit.jsonl');

/**
 * Lifetime totals, counted in the store rather than derived from a page of
 * results. The dashboard used to headline `listRuns(50).length`, which capped
 * every KPI at 50 and labelled a display window "supervised executions" — it
 * read as a total and understated the real figure roughly tenfold.
 */
export interface Stats {
  runs: number;
  interventions: number;
  byStatus: Record<string, number>;
}

interface Store {
  kind: 'sqlite' | 'jsonl';
  stats(): Stats;
  saveRun(run: Run): void;
  saveIntervention(i: Intervention): void;
  listRuns(limit: number): Run[];
  getRun(id: string): Run | undefined;
  listInterventions(runId?: string, limit?: number): Intervention[];
}

function createSqliteStore(): Store | undefined {
  let Database: any;
  try {
    Database = createRequire(import.meta.url)('better-sqlite3');
  } catch (err) {
    console.warn(
      '[sentinel] better-sqlite3 did not load:',
      (err as Error).message,
    );
    return undefined;
  }
  if (!Database) return undefined;

  const db = new Database(SQLITE_PATH);
  db.pragma('journal_mode = WAL');
  db.exec(`
    CREATE TABLE IF NOT EXISTS runs (
      id TEXT PRIMARY KEY,
      agent_name TEXT NOT NULL,
      scenario TEXT NOT NULL,
      task TEXT NOT NULL,
      status TEXT NOT NULL,
      started_at INTEGER NOT NULL,
      ended_at INTEGER,
      json TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS interventions (
      id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL,
      attempt_index INTEGER NOT NULL,
      ts INTEGER NOT NULL,
      type TEXT NOT NULL,
      severity TEXT NOT NULL,
      reason TEXT NOT NULL,
      snapshot TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_interventions_run ON interventions(run_id);
  `);

  const upsertRun = db.prepare(`
    INSERT INTO runs (id, agent_name, scenario, task, status, started_at, ended_at, json)
    VALUES (@id, @agent_name, @scenario, @task, @status, @started_at, @ended_at, @json)
    ON CONFLICT(id) DO UPDATE SET
      status = excluded.status,
      ended_at = excluded.ended_at,
      json = excluded.json
  `);
  const insertIntervention = db.prepare(`
    INSERT OR REPLACE INTO interventions
      (id, run_id, attempt_index, ts, type, severity, reason, snapshot)
    VALUES (@id, @run_id, @attempt_index, @ts, @type, @severity, @reason, @snapshot)
  `);

  return {
    kind: 'sqlite',
    saveRun(run) {
      upsertRun.run({
        id: run.id,
        agent_name: run.agentName,
        scenario: run.scenario,
        task: run.task,
        status: run.status,
        started_at: run.startedAt,
        ended_at: run.endedAt ?? null,
        json: JSON.stringify(run),
      });
    },
    saveIntervention(i) {
      insertIntervention.run({
        id: i.id,
        run_id: i.runId,
        attempt_index: i.attemptIndex,
        ts: i.ts,
        type: i.type,
        severity: i.severity,
        reason: i.reason,
        snapshot: i.snapshot === undefined ? null : JSON.stringify(i.snapshot),
      });
    },
    stats() {
      const runs = (db.prepare(`SELECT COUNT(*) c FROM runs`).get() as { c: number }).c;
      const interventions = (
        db.prepare(`SELECT COUNT(*) c FROM interventions`).get() as { c: number }
      ).c;
      const byStatus: Record<string, number> = {};
      for (const r of db
        .prepare(`SELECT status, COUNT(*) c FROM runs GROUP BY status`)
        .all() as { status: string; c: number }[]) {
        byStatus[r.status] = r.c;
      }
      return { runs, interventions, byStatus };
    },
    listRuns(limit) {
      const rows = db
        .prepare(`SELECT json FROM runs ORDER BY started_at DESC LIMIT ?`)
        .all(limit) as { json: string }[];
      return rows.map((r) => JSON.parse(r.json) as Run);
    },
    getRun(id) {
      const row = db.prepare(`SELECT json FROM runs WHERE id = ?`).get(id) as
        | { json: string }
        | undefined;
      return row ? (JSON.parse(row.json) as Run) : undefined;
    },
    listInterventions(runId, limit = 200) {
      const rows = runId
        ? db
            .prepare(
              `SELECT * FROM interventions WHERE run_id = ? ORDER BY ts ASC`,
            )
            .all(runId)
        : db
            .prepare(`SELECT * FROM interventions ORDER BY ts DESC LIMIT ?`)
            .all(limit);
      return (rows as any[]).map((r) => ({
        id: r.id,
        runId: r.run_id,
        attemptIndex: r.attempt_index,
        ts: r.ts,
        type: r.type,
        severity: r.severity,
        reason: r.reason,
        snapshot: r.snapshot ? JSON.parse(r.snapshot) : undefined,
      }));
    },
  };
}

function createJsonlStore(): Store {
  const runs = new Map<string, Run>();
  const interventions: Intervention[] = [];

  // Rehydrate whatever previous sessions appended.
  if (fs.existsSync(JSONL_PATH)) {
    for (const line of fs.readFileSync(JSONL_PATH, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try {
        const rec = JSON.parse(line);
        if (rec.__kind === 'run') runs.set(rec.data.id, rec.data);
        else if (rec.__kind === 'intervention') interventions.push(rec.data);
      } catch {
        /* skip corrupt line */
      }
    }
  }

  const append = (kind: string, data: unknown) =>
    fs.appendFileSync(
      JSONL_PATH,
      JSON.stringify({ __kind: kind, data }) + '\n',
      'utf8',
    );

  return {
    kind: 'jsonl',
    saveRun(run) {
      runs.set(run.id, run);
      append('run', run);
    },
    saveIntervention(i) {
      interventions.push(i);
      append('intervention', i);
    },
    stats() {
      const byStatus: Record<string, number> = {};
      for (const r of runs.values()) byStatus[r.status] = (byStatus[r.status] ?? 0) + 1;
      return { runs: runs.size, interventions: interventions.length, byStatus };
    },
    listRuns(limit) {
      return [...runs.values()]
        .sort((a, b) => b.startedAt - a.startedAt)
        .slice(0, limit);
    },
    getRun(id) {
      return runs.get(id);
    },
    listInterventions(runId, limit = 200) {
      if (runId) {
        return interventions
          .filter((i) => i.runId === runId)
          .sort((a, b) => a.ts - b.ts);
      }
      return [...interventions].sort((a, b) => b.ts - a.ts).slice(0, limit);
    },
  };
}

let store: Store;
try {
  // The JSONL path exists to save the demo when better-sqlite3 has no prebuilt
  // binary on the judging laptop. Until now it could only be reached by that
  // failure actually happening, so it was never exercised — which is how it
  // came to return every intervention oldest-first with no limit while SQLite
  // returned the newest 200. SENTINEL_STORE=jsonl makes the contingency
  // testable before it is needed.
  store =
    process.env.SENTINEL_STORE === 'jsonl'
      ? createJsonlStore()
      : (createSqliteStore() ?? createJsonlStore());
} catch (err) {
  console.warn(
    '[sentinel] SQLite unavailable, falling back to JSONL audit log:',
    (err as Error).message,
  );
  store = createJsonlStore();
}

console.log(`[sentinel] audit store: ${store.kind}`);

export const auditStore = store;
