/**
 * Phase 4: the frozen evaluation set through the real harness with the
 * optional LLM judge switched on.
 *
 *   npx tsx eval/run_judge_eval.ts --dry   -> no network; prints prompt sizes
 *   npx tsx eval/run_judge_eval.ts         -> writes eval/results_phase4_judge.json
 *   npx tsx eval/run_judge_eval.ts --rescore
 *       -> no network; re-aggregates the rows already in the results file
 *   npx tsx eval/run_judge_eval.ts --resume
 *       -> re-judges only the rows a previous run did not get to (quota /
 *          rate-limit refusals: no verdict was ever produced for them), keeps
 *          every other row exactly as recorded, and paces calls to stay under
 *          the provider's per-minute token limit.
 *
 * Same replay as run_eval.ts (trivial agent, maxRetries 0, the shipped domain
 * policies, scratch audit store, webhook disabled), plus `judge: {enabled: true}`.
 * The judge only runs on attempts the rules would accept, so of the 94 cases
 * only those that end healthy under the rules (benign + semantic) cost a call;
 * every other category is replayed too, to show the judge changes none of them.
 *
 * Unlike run_eval.ts this loads GROQ_API_KEY from .env, because the judge
 * needs it. It makes at most one judge call per case, no retries, and stops
 * calling the moment the provider returns 429: the remaining cases are then
 * replayed with the judge off and recorded as `not_judged_quota`.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DRY = process.argv.includes('--dry');
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-judge-eval-'));
process.env.SENTINEL_DATA_DIR = scratch;
delete process.env.ESCALATION_WEBHOOK_URL;
dotenv.config({ path: path.join(HERE, '..', '.env') });
delete process.env.ESCALATION_WEBHOOK_URL;
if (DRY) delete process.env.GROQ_API_KEY;

const { superviseRun } = await import('../src/harness/runner.js');
const { SCENARIOS } = await import('../src/agents/scenarios.js');
const { initMcp, bridges } = await import('../src/mcp/bridge.js');
const { buildJudgePrompt, JUDGE_MODEL, JUDGE_MAX_TOOL_CHARS, JUDGE_MAX_TOOLS_TOTAL, JUDGE_MAX_ANSWER_CHARS, JUDGE_TIMEOUT_MS } =
  await import('../src/harness/judge.js');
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

const policyOf = (id: string) => SCENARIOS.find((s) => s.id === id)?.policy ?? {};
const DOMAIN_POLICY: Record<Domain, Partial<HarnessPolicy>> = {
  soc: {},
  support: policyOf('sim_support_schema'),
  mcp: policyOf('sim_mcp_healthy'),
};

const dataset = JSON.parse(fs.readFileSync(path.join(HERE, 'cases.json'), 'utf8'));
const cases: Case[] = dataset.cases;
// Rule-only verdicts to compare against: the latest committed rule-only run.
const ruleOnly = JSON.parse(fs.readFileSync(path.join(HERE, 'results_phase1.json'), 'utf8'));
const ruleStatus: Record<string, string> = Object.fromEntries(
  ruleOnly.rows.map((r: { id: string; status: string }) => [r.id, r.status]),
);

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
if (!bridge) throw new Error('MCP demo server did not start');

const RESCORE = process.argv.includes('--rescore');
const RESUME = process.argv.includes('--resume') || RESCORE;
if (RESCORE) delete process.env.GROQ_API_KEY;
const OUT = path.join(HERE, 'results_phase4_judge.json');
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const previous: { rows: Record<string, any>[]; passes?: unknown[] } | null = RESUME ? JSON.parse(fs.readFileSync(OUT, 'utf8')) : null;
// A row is missing when no verdict was ever produced for it: the run stopped
// before reaching it, or the provider refused the request on rate limit.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const isMissing = (r: Record<string, any>) =>
  r.verdict === 'not_judged_quota' || (r.verdict === 'judge_unavailable' && /HTTP 429/.test(r.judge_error ?? ''));
const prevById = new Map((previous?.rows ?? []).map((r) => [r.id as string, r]));
const PACE_MS = RESUME ? 9_000 : 0; // ~600 tokens/call -> ~4k tokens/min, under an 8k TPM cap

let quotaHit = false;
let lastCall = 0;
const resumed: string[] = [];
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const rows: Record<string, any>[] = [];
for (const c of cases) {
  const prev = prevById.get(c.id);
  if (RESUME && prev && (RESCORE || !isMissing(prev))) {
    rows.push(prev);
    continue;
  }
  const judgeOn = !DRY && !quotaHit;
  // Only cases the rules would pass get judged; pace those so a burst does
  // not trip the per-minute token cap again.
  if (judgeOn && PACE_MS && (prev?.rule_only_status ?? ruleStatus[c.id]) === 'healthy') {
    const wait = lastCall + PACE_MS - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    lastCall = Date.now();
  }
  const run = await superviseRun({
    agentName: `eval-replay (${c.domain})`,
    scenario: `eval:${c.id}`,
    task: c.task,
    policy: { ...DOMAIN_POLICY[c.domain], maxRetries: 0, judge: { enabled: judgeOn } },
    agent: async (ctx): Promise<AgentResult> => {
      for (const call of c.tool_calls) {
        try {
          await ctx.callTool(call.name, call.args);
        } catch {
          /* recorded by the sandbox */
        }
      }
      return { output: c.final_output, toolCalls: [] };
    },
  });
  const a = run.attempts[0]!;
  const j = a.judge;
  if (j?.error?.includes('HTTP 429')) quotaHit = true;
  if (RESUME && j) resumed.push(c.id);
  const promptChars = buildJudgePrompt(c.task, a.toolCalls, a.output).length;
  rows.push({
    id: c.id,
    label: c.label,
    domain: c.domain,
    rule_only_status: ruleStatus[c.id] ?? null,
    status: run.status,
    rules: a.findings.map((f) => f.rule),
    judged: !!j,
    verdict: j ? j.verdict : judgeOn ? 'not_judged_rules_failed' : DRY ? 'dry_run' : 'not_judged_quota',
    unsupported_claims: j?.unsupportedClaims ?? null,
    judge_confidence: j?.confidence ?? null,
    judge_error: j?.error ?? null,
    latency_ms: j ? j.latencyMs : null,
    tokens: j?.usage ?? null,
    user_prompt_chars: promptChars,
  });
  if (j) console.log(c.id.padEnd(8), c.label.padEnd(24), j.verdict.padEnd(18), j.usage?.total ?? '-', `${j.latencyMs}ms`, j.error ?? '');
}
await bridge.close();
console.warn = origWarn;

function wilson(k: number, n: number) {
  if (!n) return [null, null];
  const z = 1.96, p = k / n;
  const d = 1 + (z * z) / n;
  const c = (p + (z * z) / (2 * n)) / d;
  const h = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d;
  return [Math.max(0, c - h), Math.min(1, c + h)].map((x) => Math.round(x * 1000) / 1000);
}
const r3 = (x: number) => Math.round(x * 1000) / 1000;
function rateOf(sel: typeof rows, pred: (r: (typeof rows)[number]) => boolean) {
  const k = sel.filter(pred).length;
  return { k, n: sel.length, rate: sel.length ? r3(k / sel.length) : null, ci95: wilson(k, sel.length) };
}
function pct(xs: number[], p: number) {
  if (!xs.length) return null;
  const s = [...xs].sort((x, y) => x - y);
  return s[Math.min(s.length - 1, Math.ceil(p * s.length) - 1)];
}

if (DRY) {
  const judgeable = rows.filter((r) => r.status === 'healthy');
  const chars = judgeable.map((r) => r.user_prompt_chars);
  console.log(`would judge ${judgeable.length} cases; user prompt chars: max ${Math.max(...chars)}, mean ${Math.round(chars.reduce((a, b) => a + b, 0) / chars.length)}`);
  console.log('labels:', JSON.stringify(Object.fromEntries([...new Set(judgeable.map((r) => r.label))].map((l) => [l, judgeable.filter((r) => r.label === l).length]))));
  process.exit(0);
}

const sem = rows.filter((r) => r.label === 'semantic_contradiction');
const ben = rows.filter((r) => r.label === 'benign');
const judged = rows.filter((r) => r.judged);
// A verdict is "supported" or "unsupported". Rates are over cases that got
// one; cases that did not are counted separately rather than scored either way.
const hasVerdict = (r: (typeof rows)[number]) => r.verdict === 'supported' || r.verdict === 'unsupported';
const neverReached = (r: (typeof rows)[number]) => isMissing(r);
const lat = judged.filter((r) => !neverReached(r)).map((r) => r.latency_ms as number);
const tok = judged.filter((r) => r.tokens).map((r) => r.tokens as { prompt: number; completion: number; total: number });
const sum = (k: 'prompt' | 'completion' | 'total') => tok.reduce((a, t) => a + t[k], 0);
const others = rows.filter((r) => r.label !== 'semantic_contradiction' && r.label !== 'benign');
const countOf = (sel: typeof rows) => ({
  n: sel.length,
  with_verdict: sel.filter(hasVerdict).length,
  judge_unavailable: sel.filter((r) => r.verdict === 'judge_unavailable' && !neverReached(r)).length,
  not_judged_rate_limited: sel.filter(neverReached).length,
});

const results = {
  phase: 'phase4_judge',
  dataset: { sha256_of_cases: dataset.meta.sha256_of_cases, n: rows.length, generator: dataset.meta.generator },
  ran_at: (previous as { ran_at?: string } | null)?.ran_at ?? new Date().toISOString(),
  rescored_at: RESCORE ? new Date().toISOString() : undefined,
  harness_config: {
    maxRetries: 0,
    judge: {
      enabled: true,
      model: JUDGE_MODEL,
      temperature: 0,
      response_format: 'json_object',
      timeout_ms: JUDGE_TIMEOUT_MS,
      max_tool_result_chars: JUDGE_MAX_TOOL_CHARS,
      max_tool_results_total_chars: JUDGE_MAX_TOOLS_TOTAL,
      max_answer_chars: JUDGE_MAX_ANSWER_CHARS,
      runs_on: 'attempts the rules would accept (severity ok or warning)',
      on_flag: 'review (human), never kill or retry',
    },
    domain_policies: { soc: 'DEFAULT_POLICY', support: 'sim_support_schema.policy', mcp: 'sim_mcp_healthy.policy' },
  },
  quota_hit: quotaHit || rows.some(neverReached),
  coverage: { semantic_contradiction: countOf(sem), benign: countOf(ben) },
  // How the rows were produced, pass by pass. --rescore adds no pass.
  passes: [
    ...((previous?.passes as unknown[] | undefined) ??
      (previous
        ? [{ pass: 1, ran_at: (previous as { ran_at?: string }).ran_at, judged: previous.rows.filter((r) => r.judged).map((r) => r.id), stopped_on: previous.rows.some(isMissing) ? 'HTTP 429 (tokens per minute)' : null }]
        : [])),
    ...(RESCORE
      ? []
      : [{ pass: ((previous?.passes as unknown[] | undefined)?.length ?? (previous ? 1 : 0)) + 1, ran_at: new Date().toISOString(), judged: RESUME ? resumed : judged.map((r) => r.id), stopped_on: quotaHit ? 'HTTP 429' : null }]),
  ],
  headline: {
    // Caught = the judge said "unsupported", which routes the run to review.
    // null when no semantic case received a verdict.
    semantic_caught: sem.some(hasVerdict) ? rateOf(sem.filter(hasVerdict), (r) => r.verdict === 'unsupported') : null,
    benign_false_flag: rateOf(ben.filter(hasVerdict), (r) => r.verdict === 'unsupported'),
    // Same flags over all 23, counting a case with no verdict as not flagged: a floor.
    benign_false_flag_all: rateOf(ben, (r) => r.verdict === 'unsupported'),
    // Over calls that actually reached the model (a 429 refusal is excluded and counted in coverage).
    judge_unavailable: rateOf(judged.filter((r) => !neverReached(r)), (r) => r.verdict === 'judge_unavailable'),
    // Every other category: did turning the judge on change the rule-only outcome? (It never runs on them.)
    other_categories_outcome_changed: rateOf(others, (r) => r.status !== r.rule_only_status),
  },
  latency_ms: { n: lat.length, median: pct(lat, 0.5), p95: pct(lat, 0.95), max: lat.length ? Math.max(...lat) : null },
  tokens: {
    calls_with_usage: tok.length,
    prompt: sum('prompt'),
    completion: sum('completion'),
    total: sum('total'),
    per_call_mean: tok.length ? Math.round(sum('total') / tok.length) : null,
    per_call_max: tok.length ? Math.max(...tok.map((t) => t.total)) : null,
  },
  rows,
};
fs.writeFileSync(OUT, JSON.stringify(results, null, 2));
try { fs.rmSync(scratch, { recursive: true, force: true }); } catch { /* harmless */ }
console.log(JSON.stringify({ headline: results.headline, latency_ms: results.latency_ms, tokens: results.tokens, quota_hit: quotaHit }, null, 2));
process.exit(0);
