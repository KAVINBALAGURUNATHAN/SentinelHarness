// Dev-only: proves the runtime policy is genuinely enforced, not decorative.
//   node scripts/test-policy.mjs
const BASE = 'http://localhost:8787';

const req = (method, p, body) =>
  fetch(BASE + p, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  }).then((r) => r.json().then((j) => ({ status: r.status, body: j })));

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function runScenario(id) {
  const { body } = await req('POST', '/api/runs', { scenario: id });
  await wait(1200);
  const run = await fetch(`${BASE}/api/runs/${body.runId}`).then((r) => r.json());
  const rules = [
    ...new Set(run.attempts.flatMap((a) => a.findings.map((f) => f.rule))),
  ];
  return { status: run.status, rules, calls: run.attempts[0]?.toolCalls?.length ?? 0 };
}

await req('POST', '/api/policy/reset');

console.log('\n1. Baseline — sim_hallucinated with default allowlist');
console.log('  ', await runScenario('sim_hallucinated'));

console.log('\n2. Tighten: remove search_siem_logs from the allowlist');
const tightened = await req('PATCH', '/api/policy', {
  allowedTools: ['lookup_ip_reputation', 'get_asset_owner', 'create_ticket'],
});
console.log('   HTTP', tightened.status, '→ allowlist now', tightened.body.policy?.allowedTools);
console.log('   re-run:', await runScenario('sim_hallucinated'));

console.log('\n3. Squeeze the tool budget to 1');
await req('PATCH', '/api/policy', { maxToolCalls: 1 });
console.log('   sim_loop:', await runScenario('sim_loop'));

console.log('\n4. Guard rails');
const danger = await req('PATCH', '/api/policy', {
  allowedTools: ['lookup_ip_reputation', 'delete_firewall_rule'],
});
console.log('   allowlisting a destructive tool →', danger.status, danger.body.issues?.[0]?.problem?.slice(0, 90));

const ghost = await req('PATCH', '/api/policy', { allowedTools: ['not_a_real_tool'] });
console.log('   allowlisting an unknown tool  →', ghost.status, ghost.body.issues?.[0]?.problem);

const silly = await req('PATCH', '/api/policy', { timeoutMs: 5 });
console.log('   timeout below the floor       →', silly.status, silly.body.issues?.[0]?.problem);

console.log('\n5. Reset');
const reset = await req('POST', '/api/policy/reset');
console.log('   modified after reset:', reset.body.modified);
console.log('   sim_hallucinated:', await runScenario('sim_hallucinated'));
process.exit(0);
