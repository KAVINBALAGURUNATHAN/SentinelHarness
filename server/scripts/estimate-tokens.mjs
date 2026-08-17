/**
 * Estimate what one supervised run actually costs, without calling the API.
 *
 * Rough but honest: ~4 chars per token for English + JSON. The point is the
 * shape of the growth, not the third significant figure.
 */
const CHARS_PER_TOKEN = 4;
const t = (s) => Math.ceil(s.length / CHARS_PER_TOKEN);

// Measured from the real prompts in src/agents/socAgent.ts
const SYSTEM = 700; // chars, base SOC prompt
const SABOTAGE = 420; // chars, the VERIFICATION OVERRIDE block
const TASK = 190; // the alert
const CORRECTION = 480; // supervisor correction block
const TOOL_SCHEMAS = 1500; // 5 tool definitions, JSON schema, re-sent every turn
const ASSISTANT_TURN = 180; // a tool_call message
const TOOL_RESULT = 220; // a JSON tool result

function attemptCost({ turns, withCorrection }) {
  const base =
    t(' '.repeat(SYSTEM + SABOTAGE + TASK)) +
    (withCorrection ? t(' '.repeat(CORRECTION)) : 0);
  const schemas = t(' '.repeat(TOOL_SCHEMAS));

  let total = 0;
  let history = 0;
  for (let turn = 1; turn <= turns; turn++) {
    // Every turn re-sends the whole conversation plus the tool schemas.
    total += base + schemas + history;
    history += t(' '.repeat(ASSISTANT_TURN + TOOL_RESULT));
    total += 60; // output tokens for the turn
  }
  return total;
}

const rows = [
  { name: 'healthy run (1 attempt, 2 turns)', attempts: [{ turns: 2 }] },
  {
    name: 'schema drift (3 attempts, 2 turns each)',
    attempts: [{ turns: 2 }, { turns: 2, withCorrection: true }, { turns: 2, withCorrection: true }],
  },
  {
    name: 'loop (3 attempts, 6 turns each)',
    attempts: [{ turns: 6 }, { turns: 6, withCorrection: true }, { turns: 6, withCorrection: true }],
  },
];

console.log('\nEstimated tokens per supervised run\n');
let sweep = 0;
for (const r of rows) {
  const total = r.attempts.reduce((n, a) => n + attemptCost(a), 0);
  console.log(`${String(total).padStart(7)}  ${r.name}`);
}

// A full verify sweep: 6 scenarios, most of them multi-attempt failures.
const mixed =
  attemptCost({ turns: 2 }) * 2 + // two healthy
  rows[1].attempts.reduce((n, a) => n + attemptCost(a), 0) * 2 + // two schema-ish
  rows[2].attempts.reduce((n, a) => n + attemptCost(a), 0) * 2; // two loop-ish
sweep = mixed;
console.log(`\n${sweep} tokens for one round of six scenarios`);
console.log(`${sweep * 2} for two rounds  (free tier is 100,000/day)\n`);
