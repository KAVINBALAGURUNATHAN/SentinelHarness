import 'dotenv/config';
import { SCENARIOS, expectedOutcomeOf } from './agents/scenarios.js';
import { groqEnabled } from './agents/groq.js';
import { superviseRun } from './harness/runner.js';
import { bridges, initMcp, mcpReady } from './mcp/bridge.js';

/**
 * In-process smoke test: runs every scenario through the supervisor and prints
 * the intervention path. Run with `npm run smoke`. LLM scenarios are skipped
 * unless GROQ_API_KEY is set.
 */

const only = process.argv[2];

const results: string[] = [];
let passed = 0;
let scored = 0;
let upstreamCount = 0;

// MCP tools are discovered at runtime, so the bridge must be up before any
// scenario that depends on them runs.
await initMcp();

for (const scenario of SCENARIOS) {
  if (only && scenario.id !== only) continue;
  if (scenario.llm && !groqEnabled()) {
    results.push(`SKIP  ${scenario.id.padEnd(22)} (needs GROQ_API_KEY)`);
    continue;
  }
  if (!mcpReady(scenario.requiresMcp)) {
    results.push(`SKIP  ${scenario.id.padEnd(22)} (MCP server '${scenario.requiresMcp}' unavailable)`);
    continue;
  }

  const run = await superviseRun({
    agentName: `${scenario.domain} (${scenario.llm ? 'groq' : 'simulated'})`,
    scenario: scenario.id,
    task: scenario.task,
    agent: scenario.build(),
    policy: scenario.policy,
  });

  // An escalation with no findings and an attempt error means the provider fell
  // over — the agent never ran. That is not a failed scenario, and reporting it
  // as one would make an outage look like a broken harness.
  const upstream =
    run.status === 'escalated' &&
    !run.attempts.some((a) => a.findings.length) &&
    run.interventions.some((i) => i.reason.startsWith('Model provider unavailable'));

  if (upstream) {
    upstreamCount++;
    results.push(
      `UPSTREAM   ${scenario.id.padEnd(20)} provider unavailable — agent never executed`,
    );
    continue;
  }

  const path = run.interventions.map((i) => i.type).join(' > ') || '(none)';
  const rules = [
    ...new Set(run.attempts.flatMap((a) => a.findings.map((f) => f.rule))),
  ].join(', ') || '(none)';

  const expected = expectedOutcomeOf(scenario.id);
  const hit = run.status === expected;
  scored++;
  if (hit) passed++;

  results.push(
    `${hit ? 'PASS' : 'FAIL'}  ${run.status.toUpperCase().padEnd(10)} ${scenario.id.padEnd(20)} ` +
      `attempts=${run.attempts.length} rules=[${rules}] path=${path}` +
      (hit ? '' : `  (expected ${expected})`),
  );
}

console.log('\n--- SentinelHarness smoke results ---');
for (const line of results) console.log(line);
console.log('-------------------------------------');
console.log(
  `${passed}/${scored} scenarios reached their declared outcome` +
    (upstreamCount ? `  ·  ${upstreamCount} skipped (model provider unavailable)` : ''),
);
console.log('');

// The MCP server runs as a child process and keeps the event loop alive, so a
// one-shot script has to close the bridge or it never exits.
await Promise.all([...bridges.values()].map((b) => b.close()));
process.exit(0);
