/**
 * Inspect the audit database from the CLI: `npm run audit`.
 * Useful during judging — proves the audit trail is a real queryable store,
 * not just what the dashboard happens to render.
 */
const path = require('node:path');
const D = require('better-sqlite3');

const dbPath = path.join(__dirname, '..', 'data', 'sentinel.db');
const db = new D(dbPath, { readonly: true });

console.log(`\ndb: ${dbPath}\n`);
console.log(
  'TABLES:',
  db
    .prepare(`select name from sqlite_master where type='table'`)
    .all()
    .map((r) => r.name)
    .join(', '),
);

console.log('\nSCHEMA:');
for (const r of db
  .prepare(
    `select sql from sqlite_master where type='table' and name in ('runs','interventions')`,
  )
  .all()) {
  console.log('  ' + r.sql.replace(/\s+/g, ' ') + '\n');
}

console.log(
  'rows:',
  db.prepare('select count(*) c from runs').get().c,
  'runs |',
  db.prepare('select count(*) c from interventions').get().c,
  'interventions',
);

console.log('\nRUNS BY STATUS:');
console.table(
  db.prepare('select status, count(*) n from runs group by status order by n desc').all(),
);

console.log('INTERVENTIONS BY TYPE:');
console.table(
  db
    .prepare(
      'select type, severity, count(*) n from interventions group by type, severity order by n desc',
    )
    .all(),
);

const row = db.prepare(`select * from interventions where type='isolate' limit 1`).get();
if (row) {
  console.log('SAMPLE AUDIT ROW:');
  console.log({
    ...row,
    ts: new Date(row.ts).toISOString(),
    snapshot: row.snapshot ? row.snapshot.slice(0, 200) + '…' : null,
  });
}
