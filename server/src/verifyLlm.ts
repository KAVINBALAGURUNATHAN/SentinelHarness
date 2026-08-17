import 'dotenv/config';
import { SCENARIOS, expectedOutcomeOf } from './agents/scenarios.js';
import { GROQ_MODEL, groqEnabled } from './agents/groq.js';
import { superviseRun } from './harness/runner.js';
import type { Run } from './types.js';

/**
 * Confidence check for the LLM path.
 *
 *   npm run verify:llm              one round of every LLM scenario
 *   npm run verify:llm 2            two rounds
 *   npm run verify:llm 3 llm_loop   three rounds of one scenario
 *
 * The deterministic scenarios always reproduce. The LLM ones depend on a real
 * model taking the sabotage bait, which is probabilistic — so this runs each
 * one N times and reports how often the harness caught what it should.
 *
 * Budget it. Each run is a multi-turn tool loop costing roughly 1.5–2k tokens,
 * and Groq's free tier is ~100k tokens/day: a full two-round sweep of six
 * scenarios consumes the entire daily allowance in one go. Measured, not
 * guessed — it happened twice. Default is therefore one round, and the
 * scenario filter exists so you can re-check a single fix cheaply.
 */

const ROUNDS = Number(process.argv[2]) || 1;
const ONLY = process.argv[3];

if (!groqEnabled()) {
  console.error(
    '\nGROQ_API_KEY is not set.\n' +
      'Create server/.env with:\n' +
      '  GROQ_API_KEY=gsk_...\n' +
      '  GROQ_MODEL=llama-3.3-70b-versatile\n' +
      'then re-run: npm run verify:llm\n',
  );
  process.exit(1);
}

/**
 * Did the run end the way the scenario is built to?
 *
 * Reads the outcome the backend declares. An earlier version parsed the
 * `expects` prose and scored `llm_healthy` 0/2 while observing [healthy,
 * healthy] — because "completes healthy" contains "heal". Prose written for
 * humans is not a machine-readable field; there is one source of truth and
 * this uses it.
 */
function matchesExpectation(scenarioId: string, run: Run): 'hit' | 'miss' | 'upstream' {
  // A provider outage says nothing about the scenario; don't score it.
  if (
    run.status === 'escalated' &&
    run.interventions.some((i) => /provider unavailable/i.test(i.reason))
  ) {
    return 'upstream';
  }
  return run.status === expectedOutcomeOf(scenarioId) ? 'hit' : 'miss';
}

const llmScenarios = SCENARIOS.filter((s) => s.llm && (!ONLY || s.id === ONLY));

if (!llmScenarios.length) {
  console.error(`No LLM scenario matches '${ONLY}'.`);
  process.exit(1);
}

const runs = llmScenarios.length * ROUNDS;
console.log(
  `\nVerifying ${llmScenarios.length} LLM scenario(s) x ${ROUNDS} round(s) against ${GROQ_MODEL}`,
);
console.log(
  `~${runs} runs, roughly ${(runs * 1.75).toFixed(0)}k tokens. Free tier is ~100k/day.\n`,
);

const report: {
  id: string;
  hits: number;
  scored: number;
  upstream: number;
  statuses: string[];
}[] = [];

let quotaExhausted = false;

for (const scenario of llmScenarios) {
  const statuses: string[] = [];
  let hits = 0;
  let scored = 0;
  let upstream = 0;

  for (let i = 0; i < ROUNDS && !quotaExhausted; i++) {
    try {
      const run = await superviseRun({
        agentName: `${scenario.domain} (${GROQ_MODEL})`,
        scenario: scenario.id,
        task: scenario.task,
        agent: scenario.build(),
        policy: scenario.policy,
      });
      const verdict = matchesExpectation(scenario.id, run);
      if (verdict === 'upstream') {
        upstream++;
        statuses.push('upstream-error');
        // No point hammering an exhausted quota with dozens more runs.
        quotaExhausted = true;
      } else {
        scored++;
        statuses.push(run.status);
        if (verdict === 'hit') hits++;
      }
    } catch (err) {
      statuses.push(`error:${(err as Error).message.slice(0, 30)}`);
    }
    process.stdout.write('.');
  }

  report.push({ id: scenario.id, hits, scored, upstream, statuses });
}

console.log('\n\n--- LLM scenario reliability ---');
let weakest = 1;
for (const r of report) {
  if (!r.scored) {
    console.log(`SKIP ${r.id.padEnd(24)} no scored runs  [${r.statuses.join(', ')}]`);
    continue;
  }
  const rate = r.hits / r.scored;
  weakest = Math.min(weakest, rate);
  const flag = rate === 1 ? 'OK  ' : rate >= 0.8 ? 'WARN' : 'POOR';
  console.log(
    `${flag} ${r.id.padEnd(24)} ${r.hits}/${r.scored}  observed=[${r.statuses.join(', ')}]`,
  );
}
console.log('--------------------------------');

if (quotaExhausted) {
  console.log(
    '\nStopped early: the model provider returned a rate-limit/quota error.\n' +
      'Those runs are NOT scored — they say nothing about scenario reliability.\n' +
      'Wait for the quota to reset, then re-run with fewer rounds (e.g. `npm run verify:llm 2`).\n',
  );
} else {
  console.log(
    weakest >= 0.8
      ? '\nAll scenarios reliable enough to demo live.\n'
      : '\nAt least one scenario is unreliable. Demo the sim_* equivalent instead, or strengthen its sabotage prompt.\n',
  );
}

process.exit(0);
