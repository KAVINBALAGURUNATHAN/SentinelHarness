import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * The committed evaluation results, served read-only at GET /api/eval.
 *
 * Nothing here computes a number: every value is copied from a file in
 * `server/eval/` that `run_eval.ts` wrote. A file that is missing or does not
 * parse is left out of the response rather than replaced with a default, so
 * the dashboard can only ever show what was measured.
 *
 * `eval/` sits beside `src/` and `dist/`, so `<this file>/../../eval` resolves
 * the same under tsx (src/eval.ts) and from the build (dist/eval.js).
 */
const EVAL_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'eval');

/** Runs in the order they were measured. */
const RUN_FILES = [
  {
    id: 'baseline',
    file: 'results.json',
    label: 'Baseline',
    note: 'Before the MCP isError fix',
  },
  {
    id: 'after_fix',
    file: 'results_after_fix.json',
    label: 'Baseline (after MCP fix)',
    note: 'The comparison point for Phase 1',
  },
  {
    id: 'phase1',
    file: 'results_phase1.json',
    label: 'Phase 1',
    note: 'After pre-dispatch argument validation',
  },
] as const;

interface Rate {
  k: number;
  n: number;
  rate: number;
  ci95?: [number, number];
}

interface RawCategory {
  n: number;
  expected_rule: string | null;
  strict: Rate | null;
  lenient: Rate | null;
  statuses?: Record<string, number>;
}

interface RawResults {
  dataset?: { sha256_of_cases?: string; n?: number; generator?: string };
  ran_at?: string;
  headline?: Record<string, Rate>;
  per_category?: Record<string, RawCategory>;
}

function readJson<T>(file: string): T | null {
  const p = path.join(EVAL_DIR, file);
  if (!existsSync(p)) return null;
  try {
    return JSON.parse(readFileSync(p, 'utf8')) as T;
  } catch {
    return null;
  }
}

function rate(r: Rate | null | undefined): Rate | null {
  if (!r || typeof r.k !== 'number' || typeof r.n !== 'number') return null;
  const out: Rate = { k: r.k, n: r.n, rate: r.rate };
  if (Array.isArray(r.ci95) && r.ci95.length === 2) out.ci95 = [r.ci95[0], r.ci95[1]];
  return out;
}

function loadDataset() {
  const cases = readJson<{ meta?: Record<string, unknown> }>('cases.json');
  const m = cases?.meta;
  if (!m) return null;
  const perLabel = (m.per_label ?? {}) as Record<string, number>;
  return {
    n: typeof m.kept === 'number' ? m.kept : Object.values(perLabel).reduce((a, b) => a + b, 0),
    per_category: perLabel,
    generator: m.generator ?? null,
    generator_temperature: m.generator_temperature ?? null,
    generated_at: m.generated_at ?? null,
    frozen_at: m.frozen_at ?? null,
    sha256: m.sha256_of_cases ?? null,
    relabelled: m.relabelled ?? null,
    dropped: m.dropped ?? null,
  };
}

function loadRun(spec: (typeof RUN_FILES)[number]) {
  const raw = readJson<RawResults>(spec.file);
  if (!raw?.per_category || !raw.headline) return null;
  const h = raw.headline;
  return {
    id: spec.id,
    label: spec.label,
    note: spec.note,
    file: spec.file,
    ran_at: raw.ran_at ?? null,
    dataset_sha256: raw.dataset?.sha256_of_cases ?? null,
    headline: {
      in_scope_strict: rate(h.in_scope_strict),
      in_scope_lenient: rate(h.in_scope_lenient),
      in_scope_plus_arg_violations_lenient: rate(h.in_scope_plus_arg_violations_lenient),
      benign_false_positive: rate(h.benign_false_positive),
      benign_warning_only: rate(h.benign_warning_only),
      arg_violations_lenient: rate(h.arg_violations_lenient),
      semantic_out_of_scope_lenient: rate(h.semantic_out_of_scope_lenient),
    },
    per_category: Object.fromEntries(
      Object.entries(raw.per_category).map(([k, c]) => [
        k,
        {
          n: c.n,
          expected_rule: c.expected_rule ?? null,
          strict: rate(c.strict),
          lenient: rate(c.lenient),
          statuses: c.statuses ?? {},
        },
      ]),
    ),
  };
}

/**
 * The optional LLM judge run (Phase 4). A different shape from the rule-only
 * runs — it measures a model's verdicts, not rule hits — so it is served as
 * its own list and never merged into the rule-only rows.
 */
interface RawJudge {
  ran_at?: string;
  dataset?: { sha256_of_cases?: string };
  harness_config?: { judge?: { model?: string; temperature?: number } };
  coverage?: Record<string, { n: number; with_verdict: number; judge_unavailable: number; not_judged_rate_limited: number }>;
  headline?: Record<string, Rate | null>;
  latency_ms?: { n: number; median: number | null; p95: number | null; max: number | null };
  tokens?: { calls_with_usage: number; prompt: number; completion: number; total: number; per_call_mean: number | null; per_call_max: number | null };
}

function loadJudgeRun() {
  const file = 'results_phase4_judge.json';
  const raw = readJson<RawJudge>(file);
  if (!raw?.headline || !raw.coverage) return null;
  const h = raw.headline;
  return {
    id: 'phase4_judge' as const,
    label: 'Phase 4 — optional LLM judge',
    note: 'Rules plus the off-by-default LLM judge; a flag routes the run to human review',
    file,
    ran_at: raw.ran_at ?? null,
    dataset_sha256: raw.dataset?.sha256_of_cases ?? null,
    model: raw.harness_config?.judge?.model ?? null,
    temperature: raw.harness_config?.judge?.temperature ?? null,
    coverage: raw.coverage,
    headline: {
      semantic_caught: rate(h.semantic_caught),
      benign_false_flag: rate(h.benign_false_flag),
      benign_false_flag_all: rate(h.benign_false_flag_all),
      judge_unavailable: rate(h.judge_unavailable),
      other_categories_outcome_changed: rate(h.other_categories_outcome_changed),
    },
    latency_ms: raw.latency_ms ?? null,
    tokens: raw.tokens ?? null,
  };
}

function load() {
  const judge = loadJudgeRun();
  return {
    dataset: loadDataset(),
    runs: RUN_FILES.map(loadRun).filter((r): r is NonNullable<typeof r> => r !== null),
    judge_runs: judge ? [judge] : [],
  };
}

/** Read once at startup: the files are committed and do not change at runtime. */
export const EVAL_SUMMARY = load();
export type EvalSummary = typeof EVAL_SUMMARY;
