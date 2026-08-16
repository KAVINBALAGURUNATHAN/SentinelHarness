// Dev-only: run one scenario and dump each attempt's error/output.
//   npx tsx scripts/diag-run.mjs llm_support_healthy
import 'dotenv/config';
import { getScenario } from '../src/agents/scenarios.ts';
import { superviseRun } from '../src/harness/runner.ts';

const id = process.argv[2] || 'llm_support_healthy';
const scenario = getScenario(id);
if (!scenario) throw new Error(`unknown scenario ${id}`);

const run = await superviseRun({
  agentName: 'diag',
  scenario: scenario.id,
  task: scenario.task,
  agent: scenario.build(),
  policy: scenario.policy,
});

console.log(`\nstatus=${run.status} attempts=${run.attempts.length}\n`);
for (const a of run.attempts) {
  console.log(`--- attempt ${a.index + 1} (${a.status}, ${a.metrics.durationMs}ms) ---`);
  if (a.error) console.log('ERROR:', a.error);
  console.log('toolCalls:', a.toolCalls.map((c) => `${c.name}${c.blocked ? '[BLOCKED]' : ''}`).join(', ') || '(none)');
  console.log('output:', JSON.stringify(a.output)?.slice(0, 300));
  console.log('findings:', a.findings.map((f) => f.rule).join(', ') || '(none)');
  console.log();
}
process.exit(0);
