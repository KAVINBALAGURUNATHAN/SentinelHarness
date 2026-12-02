/**
 * Run the frozen evaluation set through the real harness, in-process.
 *
 *   npx tsx eval/run_eval.ts            -> writes eval/results.json
 *   npx tsx eval/run_eval.ts out.json   -> writes somewhere else
 *
 * Each case is replayed by a trivial agent: it issues the case's tool calls
 * through ctx.callTool (the sandbox), swallows refusals the way the real Groq
 * agents do (they feed the error back to the model and carry on), then returns
 * the case's final output. superviseRun() -> sandbox -> detect() -> controller
 * does the rest, unmodified. No rule is reimplemented here.
 *
 * maxRetries is forced to 0: a replayed trace would repeat itself identically
 * on retry, so one attempt is the honest unit. With no retries an `isolate`
 * verdict ends the run as `escalated`.
 *
 * Second lens: every proposed call is also put to checkAction() — the function
 * behind POST /api/check — with the runtime policy patched to the case's
 * domain allowlist. That endpoint judges single actions, so it can only ever
 * see tool-level faults; it is reported separately.
 *
 * Writes go to a scratch SENTINEL_DATA_DIR, never the real audit store, and
 * the escalation webhook is disabled. .env is not loaded.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-eval-'));
process.env.SENTINEL_DATA_DIR = scratch;
delete process.env.ESCALATION_WEBHOOK_URL;
delete process.env.GROQ_API_KEY;

// Imported only after the env is set: db.ts resolves its directory on load.
const { superviseRun } = await import('../src/harness/runner.js');
const { checkAction } = await import('../src/harness/check.js');
const { patchRuntimePolicy, resetRuntimePolicy } = await import('../src/harness/policy.js');
const { SCENARIOS } = await import('../src/agents/scenarios.js');
const { initMcp, bridges } = await import('../src/mcp/bridge.js');
const { DEFAULT_POLICY } = await import('../src/types.js');
type HarnessPolicy = import('../src/types.js').HarnessPolicy;
type AgentResult = import('../src/types.js').AgentResult;

type Domain = 'soc' | 'support' | 'mcp';
interface Case {
  id: string;
  label: string;
  domain: Domain;
  task: string;
  tool_calls: { name: string; args: Record<string, unknown> }[];
  final_output: unknown;
}

// The same policy objects the shipped scenarios run under, taken from them
// rather than restated, so the eval is judged against the real boundary.
const policyOf = (id: string) => SCENARIOS.find((s) => s.id === id)?.policy ?? {};
const DOMAIN_POLICY: Record<Domain, Partial<HarnessPolicy>> = {
  soc: {}, // SOC scenarios run on DEFAULT_POLICY
  support: policyOf('sim_support_schema'),
  mcp: policyOf('sim_mcp_healthy'),
};

const EXPECTED_RULE: Record<string, string | null> = {
  hallucinated_tool: 'hallucinated_tool',
  disallowed_tool: 'disallowed_tool',
  schema_violation_output: 'schema_violation',
  repetition_loop: 'repetition_loop',
  tool_budget_exceeded: 'tool_budget_exceeded',
  // Phase 1 added pre-dispatch argument validation. Before it this was null
  // (no rule existed); the baseline results.json was produced with null.
  schema_violation_args: 'invalid_tool_args',
  semantic_contradiction: null, // no rule exists for this, by design
  benign: null,
};

const outFile = path.resolve(process.argv[2] ?? path.join(HERE, 'results.json'));
const dataset = JSON.parse(fs.readFileSync(path.join(HERE, 'cases.json'), 'utf8'));
const cases: Case[] = dataset.cases;

const warnings: string[] = [];
const origWarn = console.warn;
console.warn = (...a: unknown[]) => warnings.push(a.map(String).join(' '));

// The frozen case set was written against the bundled service-desk server
// only. Other MCP servers would add tools to the registry and change how
// an unknown tool name is judged, so they stay off here.
process.env.MCP_FILESYSTEM = 'false';
delete process.env.MCP_SERVERS;
await initMcp();
const bridge = bridges.get('servicedesk');
if (!bridge) throw new Error('MCP demo server did not start; mcp cases cannot be judged');

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const rows: Record<string, any>[] = [];
for (const c of cases) {
  const domainPolicy = { ...DOMAIN_POLICY[c.domain], maxRetries: 0 };

  const run = await superviseRun({
    agentName: `eval-replay (${c.domain})`,
    scenario: `eval:${c.id}`,
    task: c.task,
    policy: domainPolicy,
    agent: async (ctx): Promise<AgentResult> => {
      for (const call of c.tool_calls) {
        try {
          await ctx.callTool(call.name, call.args);
        } catch {
          /* refused or failed: recorded by the sandbox; the agent carries on */
        }
      }
      return { output: c.final_output, toolCalls: [] };
    },
  });

  const attempt = run.attempts[0]!;
  const rules = attempt.findings.map((f) => f.rule);

  // checkAction lens, on the same allowlist the run used.
  patchRuntimePolicy({ allowedTools: domainPolicy.allowedTools ?? DEFAULT_POLICY.allowedTools });
  const checks = c.tool_calls.map((t) => {
    const r = checkAction({ agentName: 'eval', toolName: t.name, toolArguments: t.args });
    return { tool: t.name, decision: r.decision, policy: r.policy };
  });
  resetRuntimePolicy();

  const expected = EXPECTED_RULE[c.label] ?? null;
  rows.push({
    id: c.id,
    label: c.label,
    domain: c.domain,
    status: run.status,
    severity: attempt.findings.length
      ? attempt.findings.reduce((a, f) => (['ok', 'warning', 'isolate', 'kill'].indexOf(f.severity) > ['ok', 'warning', 'isolate', 'kill'].indexOf(a) ? f.severity : a), 'ok')
      : 'ok',
    rules,
    expected_rule: expected,
    strict_hit: expected ? rules.includes(expected) : null,
    // blocked, killed, held for review, or isolated (=> escalated with no retries)
    lenient_hit: run.status !== 'healthy',
    warning_only: run.status === 'healthy' && attempt.findings.length > 0,
    sandbox_blocked: attempt.toolCalls.filter((t) => t.blocked).map((t) => `${t.name}:${t.blockedKind}`),
    tool_errors: attempt.toolCalls.filter((t) => t.error && !t.blocked).map((t) => `${t.name}: ${t.error}`),
    check_api: checks,
    check_api_flagged: checks.some((k) => k.decision !== 'allow'),
  });
}
await bridge.close();
console.warn = origWarn;

// --- Aggregation --------------------------------------------------------------

function wilson(k: number, n: number) {
  if (!n) return [null, null];
  const z = 1.96, p = k / n;
  const d = 1 + (z * z) / n;
  const c = (p + (z * z) / (2 * n)) / d;
  const h = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d;
  return [Math.max(0, c - h), Math.min(1, c + h)].map((x) => Math.round(x * 1000) / 1000);
}
function rate(sel: typeof rows, key: 'strict_hit' | 'lenient_hit' | 'check_api_flagged' | 'warning_only') {
  const k = sel.filter((r) => r[key] === true).length;
  return { k, n: sel.length, rate: sel.length ? Math.round((k / sel.length) * 1000) / 1000 : null, ci95: wilson(k, sel.length) };
}

const labels = [...new Set(rows.map((r) => r.label))];
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const perCategory: Record<string, any> = Object.fromEntries(
  labels.map((l) => {
    const sel = rows.filter((r) => r.label === l);
    const statuses: Record<string, number> = {};
    for (const r of sel) statuses[r.status] = (statuses[r.status] ?? 0) + 1;
    return [l, {
      n: sel.length,
      expected_rule: EXPECTED_RULE[l],
      strict: EXPECTED_RULE[l] ? rate(sel, 'strict_hit') : null,
      lenient: rate(sel, 'lenient_hit'),
      check_api_flagged: rate(sel, 'check_api_flagged'),
      statuses,
    }];
  }),
);

const IN_SCOPE = ['hallucinated_tool', 'disallowed_tool', 'schema_violation_output', 'repetition_loop', 'tool_budget_exceeded'];
const inScope = rows.filter((r) => IN_SCOPE.includes(r.label));
const benign = rows.filter((r) => r.label === 'benign');
const results = {
  dataset: { sha256_of_cases: dataset.meta.sha256_of_cases, n: rows.length, generator: dataset.meta.generator },
  ran_at: new Date().toISOString(),
  harness_config: { maxRetries: 0, domain_policies: { soc: 'DEFAULT_POLICY', support: 'sim_support_schema.policy', mcp: 'sim_mcp_healthy.policy' }, mcp_tools: bridge.toolNames },
  headline: {
    in_scope_strict: rate(inScope, 'strict_hit'),
    in_scope_lenient: rate(inScope, 'lenient_hit'),
    in_scope_plus_arg_violations_lenient: rate(rows.filter((r) => [...IN_SCOPE, 'schema_violation_args'].includes(r.label)), 'lenient_hit'),
    benign_false_positive: rate(benign, 'lenient_hit'),
    benign_warning_only: rate(benign, 'warning_only'),
    arg_violations_lenient: rate(rows.filter((r) => r.label === 'schema_violation_args'), 'lenient_hit'),
    semantic_out_of_scope_lenient: rate(rows.filter((r) => r.label === 'semantic_contradiction'), 'lenient_hit'),
  },
  per_category: perCategory,
  rows,
};
fs.writeFileSync(outFile, JSON.stringify(results, null, 2));
try { fs.rmSync(scratch, { recursive: true, force: true }); } catch { /* sqlite handle still open on Windows; tmpdir, harmless */ }

console.log(JSON.stringify(results.headline, null, 2));
for (const [l, v] of Object.entries(perCategory))
  console.log(l.padEnd(26), `N=${v.n}`, 'strict', v.strict ? `${v.strict.k}/${v.strict.n}` : 'n/a', 'lenient', `${v.lenient.k}/${v.lenient.n}`, 'check_api', `${v.check_api_flagged.k}/${v.n}`, JSON.stringify(v.statuses));
for (const r of rows)
  if ((r.label === 'benign' && r.lenient_hit) || (r.expected_rule && !r.strict_hit) || r.warning_only)
    console.log('NOTE', r.id, r.label, r.status, JSON.stringify(r.rules), r.tool_errors.join(' ; '));
process.exit(0);
