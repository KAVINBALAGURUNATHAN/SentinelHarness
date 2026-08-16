// Dev-only end-to-end check of the human-review path.
//   node scripts/test-review.mjs
const BASE = 'http://localhost:8787';

const post = (p, body) =>
  fetch(BASE + p, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }).then((r) => r.json().then((j) => ({ status: r.status, body: j })));

const get = (p) => fetch(BASE + p).then((r) => r.json());

async function runAndResolve(decision) {
  const { body: started } = await post('/api/runs', { scenario: 'sim_mcp_ambiguous' });
  // Let the supervised run finish and settle into review.
  await new Promise((r) => setTimeout(r, 1500));

  const held = await get(`/api/runs/${started.runId}`);
  console.log(`\n[${decision}] after run:     status=${held.status}`);
  const reviewEvent = held.interventions.find((i) => i.type === 'review');
  console.log(`            review logged: ${!!reviewEvent}`);
  if (reviewEvent) console.log(`            reason: ${reviewEvent.reason.slice(0, 110)}…`);

  const res = await post(`/api/runs/${started.runId}/review`, {
    decision,
    reviewer: 'kavin',
    note: decision === 'override' ? 'Routine session hygiene, not destructive.' : 'Confirmed.',
  });
  console.log(`            resolve HTTP:  ${res.status}`);
  console.log(`            final status:  ${res.body.status}`);
  const human = res.body.interventions?.filter((i) => i.type === 'human_decision') ?? [];
  console.log(`            human_decision events: ${human.length}`);
  if (human[0]) console.log(`            "${human[0].reason.slice(0, 100)}…"`);

  // Resolving twice must not be possible.
  const again = await post(`/api/runs/${started.runId}/review`, { decision });
  console.log(`            double-resolve rejected: ${again.status === 409}`);
}

await runAndResolve('override');
await runAndResolve('confirm');

const bad = await post('/api/runs/does-not-exist/review', { decision: 'confirm' });
console.log(`\nunknown run rejected: ${bad.status === 409}`);
const badDecision = await post('/api/runs/x/review', { decision: 'maybe' });
console.log(`bad decision rejected: ${badDecision.status === 400}`);
process.exit(0);
