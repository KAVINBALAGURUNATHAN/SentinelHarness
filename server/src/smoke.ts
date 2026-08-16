import 'dotenv/config';
import { SCENARIOS } from './agents/scenarios.js';
import { groqEnabled } from './agents/groq.js';
import { superviseRun } from './harness/runner.js';
import { initMcp } from './mcp/bridge.js';

/**
 * In-process smoke test: runs every scenario through the supervisor and prints
 * the intervention path. Run with `npm run smoke`. LLM scenarios are skipped
 * unless GROQ_API_KEY is set.
 */

const only = process.argv[2];

const results: string[] = [];

// MCP tools are discovered at runtime, so the bridge must be up before any
// scenario that depends on them runs.
const bridge = await initMcp();

for (const scenario of SCENARIOS) {
  if (only && scenario.id !== only) continue;
  if (scenario.llm && !groqEnabled()) {
    results.push(`SKIP  ${scenario.id.padEnd(22)} (needs GROQ_API_KEY)`);
    continue;
  }
  if (scenario.requiresMcp && !bridge) {
    results.push(`SKIP  ${scenario.id.padEnd(22)} (MCP server unavailable)`);
    continue;
  }

  const run = await superviseRun({
    agentName: `${scenario.domain} (${scenario.llm ? 'groq' : 'simulated'})`,
    scenario: scenario.id,
    task: scenario.task,
    agent: scenario.build(),
    policy: scenario.policy,
  });

  const path = run.interventions.map((i) => i.type).join(' > ') || '(none)';
  const rules = [
    ...new Set(run.attempts.flatMap((a) => a.findings.map((f) => f.rule))),
  ].join(', ') || '(none)';

  results.push(
    `${run.status.toUpperCase().padEnd(10)} ${scenario.id.padEnd(20)} ` +
      `attempts=${run.attempts.length} rules=[${rules}] path=${path}`,
  );
}

console.log('\n--- SentinelHarness smoke results ---');
for (const line of results) console.log(line);
console.log('-------------------------------------\n');

// The MCP server runs as a child process and keeps the event loop alive, so a
// one-shot script has to close the bridge or it never exits.
await bridge?.close();
process.exit(0);
