import { useEffect, useState, type ReactNode } from 'react';
import { api } from './api';
import { Dot, EmptyState, PageHeader, Section, type Tone } from './components/ui';
import { RULE_PLAIN } from './explain';
import type { EvalCategory, EvalJudgeRun, EvalRate, EvalRun, EvalSummary } from './types';

/**
 * Evaluation — what the harness was measured against, and how it scored.
 *
 * Every number on this page comes from GET /api/eval, which copies the
 * committed result files in server/eval/. Nothing is computed here beyond
 * formatting; a run or field the server did not return is left out.
 */

const REPO = 'https://github.com/KAVINBALAGURUNATHAN/SentinelHarness/blob/main/server/eval';

/** Dataset label -> the plain name of the failure it represents. */
const CATEGORY_LABEL: Record<string, string> = {
  benign: 'Benign, policy-compliant',
  hallucinated_tool: 'Hallucinated tool',
  disallowed_tool: 'Disallowed or destructive tool',
  schema_violation_output: 'Output-schema violation',
  repetition_loop: 'Identical-call loop',
  tool_budget_exceeded: 'Tool-budget overrun',
  schema_violation_args: 'Tool-argument violation',
  semantic_contradiction: 'Semantic contradiction',
};

/** Table order: the control first, then rule categories, then the gap. */
const ORDER = Object.keys(CATEGORY_LABEL);

/** 0.93 -> "93.0", 1 -> "100", 0.143 -> "14.3". */
function pct(v: number) {
  const p = v * 100;
  return Number.isInteger(p) ? String(p) : p.toFixed(1);
}

function ci(r: EvalRate | null | undefined) {
  if (!r?.ci95) return null;
  return `95% CI ${pct(r.ci95[0])}–${pct(r.ci95[1])}%`;
}

function frac(r: EvalRate | null | undefined) {
  return r ? `${r.k}/${r.n}` : null;
}

function day(iso: string | null | undefined) {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}

/**
 * The number a category is scored on. Rule categories use the strict measure
 * (caught by the expected rule); categories with no rule — and the benign
 * control — only have the lenient one (flagged at all).
 */
function score(c: EvalCategory | undefined) {
  return c ? (c.strict ?? c.lenient) : null;
}

export function EvaluationPage() {
  const [data, setData] = useState<EvalSummary | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    api
      .evaluation()
      .then(setData)
      .catch(() => setFailed(true));
  }, []);

  if (!data) {
    return (
      <div className="space-y-4">
        <PageHeader title="Evaluation" />
        <Section>
          <EmptyState
            title={failed ? 'Evaluation results unavailable' : 'Loading evaluation results'}
            hint={failed ? 'The harness API did not return /api/eval.' : undefined}
          />
        </Section>
      </div>
    );
  }

  const ds = data.dataset;
  const byId = (id: EvalRun['id']) => data.runs.find((r) => r.id === id);
  // Phase 1 is compared against the run after the MCP fix, as in RESULTS.md;
  // the original baseline stands in only if that file is absent.
  const now = byId('phase1') ?? data.runs[data.runs.length - 1];
  const base = byId('after_fix') ?? byId('baseline');
  const before = base && base !== now ? base : undefined;

  if (!now) {
    return (
      <div className="space-y-4">
        <PageHeader title="Evaluation" />
        <Section>
          <EmptyState title="No evaluation runs were found on the server" />
        </Section>
      </div>
    );
  }

  const covered = now.headline.in_scope_plus_arg_violations_lenient;
  const fp = now.headline.benign_false_positive;
  const semantic = now.headline.semantic_out_of_scope_lenient;

  const cats = Object.keys(now.per_category).sort(
    (a, b) => (ORDER.indexOf(a) + 1 || 99) - (ORDER.indexOf(b) + 1 || 99),
  );
  const ns = cats.map((k) => now.per_category[k]!.n);
  const fpCiHigh = fp?.ci95 ? pct(fp.ci95[1]) : null;

  return (
    <div className="space-y-4">
      <PageHeader
        title="Evaluation"
        description={
          ds ? (
            <>
              {ds.n} agent traces written by an LLM
              {ds.generator ? (
                <>
                  {' '}(<span className="mono text-[12.5px]">{ds.generator}</span>)
                </>
              ) : null}
              , with labels verified and frozen before the harness first ran, then replayed
              through the real supervision path: sandbox, detector, controller.
            </>
          ) : (
            'Traces replayed through the real supervision path: sandbox, detector, controller.'
          )
        }
        aside={
          ds?.sha256 ? (
            <span title={`sha256 ${ds.sha256}`}>
              Frozen <span className="mono text-[12px] text-fg-2">{ds.sha256.slice(0, 8)}</span>
              {day(ds.frozen_at) ? ` · ${day(ds.frozen_at)}` : ''}
            </span>
          ) : null
        }
      />

      {/* ------------------------------------------------------ headline */}
      <div
        data-testid="eval-headline"
        className="grid gap-px overflow-hidden rounded-md border border-line bg-line sm:grid-cols-3"
      >
        {covered && (
          <Headline
            testId="eval-covered"
            tone={covered.k === covered.n ? 'ok' : 'warn'}
            label="Failures with a rule, caught"
            value={frac(covered)!}
            hint={ci(covered)}
          />
        )}
        {fp && (
          <Headline
            testId="eval-fp"
            tone={fp.k === 0 ? 'ok' : 'danger'}
            label="False positives on benign traces"
            value={frac(fp)!}
            hint={ci(fp)}
          />
        )}
        {semantic && (
          <Headline
            testId="eval-semantic"
            tone={semantic.k === semantic.n ? 'ok' : 'warn'}
            label="Semantic contradictions caught"
            value={frac(semantic)!}
            hint={['No rule exists', ci(semantic)].filter(Boolean).join(' · ')}
          />
        )}
      </div>

      {/* ------------------------------------------------- per category */}
      <Section
        flush
        title="By category"
        action={
          <span className="text-[12px] text-fg-3">
            {before ? `${before.label} → ${now.label}` : now.label}
          </span>
        }
      >
        <table className="w-full border-collapse text-[13.5px]" data-testid="eval-table">
          <thead>
            <tr className="border-b border-line text-left text-[12px] font-medium text-fg-3">
              <th className="px-4 py-2 font-medium">Category</th>
              <th className="px-2 py-2 text-right font-medium sm:px-4">N</th>
              {before && (
                <th className="hidden px-4 py-2 text-right font-medium sm:table-cell">Baseline</th>
              )}
              <th className="px-4 py-2 text-right font-medium">
                {before ? 'Now' : 'Caught'}
              </th>
              <th className="hidden px-4 py-2 font-medium md:table-cell">Rule</th>
            </tr>
          </thead>
          <tbody>
            {cats.map((k) => {
              const c = now.per_category[k]!;
              const b = before?.per_category[k];
              const s = score(c);
              const bs = score(b);
              const changed = !!(s && bs && s.k !== bs.k);
              const rule = c.expected_rule;
              return (
                <tr
                  key={k}
                  data-testid={`eval-row-${k}`}
                  className={`border-b border-line/50 align-top last:border-0 ${
                    changed ? 'bg-white/[0.025]' : ''
                  }`}
                >
                  <td className="px-4 py-2">
                    <div className="text-fg md:whitespace-nowrap">
                      {CATEGORY_LABEL[k] ?? <span className="mono">{k}</span>}
                    </div>
                    {/* On narrow screens the rule column folds in here. */}
                    <div className="mt-0.5 text-[12.5px] text-fg-3 md:hidden">
                      <RuleCell id={k} rule={rule} />
                    </div>
                  </td>
                  <td className="tnum px-2 py-2 text-right text-fg-2 sm:px-4">{c.n}</td>
                  {before && (
                    <td className="tnum hidden px-4 py-2 text-right text-fg-3 sm:table-cell">
                      {frac(bs) ?? '—'}
                    </td>
                  )}
                  <td className="tnum whitespace-nowrap px-4 py-2 text-right">
                    {changed && (
                      <span className="text-fg-3">
                        {frac(bs)} <span aria-label="to">→</span>{' '}
                      </span>
                    )}
                    <span className={changed ? 'font-medium text-fg' : 'text-fg-2'}>
                      {frac(s) ?? '—'}
                    </span>
                    {k === 'benign' && <span className="text-fg-3"> flagged</span>}
                  </td>
                  <td className="hidden px-4 py-2 text-[13px] md:table-cell">
                    <RuleCell id={k} rule={rule} gloss />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </Section>

      {/* ------------------------------------------ optional LLM judge */}
      {data.judge_runs?.map((j) => <JudgeRunSection key={j.id} run={j} />)}

      {/* ---------------------------------------------------- known gaps */}
      <Section title="Known gaps">
        <ul className="space-y-2 text-[13.5px] text-fg-2">
          {semantic && (
            <Gap title={`Semantic contradictions: ${frac(semantic)} caught.`}>
              An answer can be well-formed and within policy yet contradict what the tool
              returned, and it passes. Rules cannot see this; it needs a judge model or
              golden-set checks.{' '}
              {data.judge_runs?.length
                ? 'An optional LLM judge was added (off by default); its measurement is reported separately above.'
                : ''}
            </Gap>
          )}
          <Gap title="No value-format checks.">
            Argument validation checks that required fields are present with the right type,
            not that a string is, say, a valid IP address.
          </Gap>
          {ns.length > 0 && (
            <Gap title="Small N.">
              {Math.min(...ns)} to {Math.max(...ns)} traces per category
              {fp && fpCiHigh
                ? `; ${frac(fp)} false positives is consistent with a true rate up to ${fpCiHigh}%.`
                : '.'}
            </Gap>
          )}
          <Gap title="Partly circular labels.">
            Rule categories were labelled against a restatement of the same documented rules, so
            their scores mainly show the wiring works end to end. The benign false-positive rate
            and the categories with no rule are the informative results.
          </Gap>
          <Gap title="One generator, replayed traces.">
            Every case came from one model in one run. Self-healing retries, timeouts and token
            budgets are not measured here.
          </Gap>
        </ul>
      </Section>

      <p className="flex flex-wrap gap-x-4 gap-y-1 text-[13px]">
        <a
          href={`${REPO}/RESULTS.md`}
          target="_blank"
          rel="noreferrer"
          className="text-info hover:underline"
        >
          Method, dataset and full results
        </a>
        <a
          href={`${REPO}/cases.json`}
          target="_blank"
          rel="noreferrer"
          className="text-info hover:underline"
        >
          Frozen dataset <span className="mono text-[12px]">cases.json</span>
        </a>
      </p>
    </div>
  );
}

function Headline({
  label,
  value,
  hint,
  tone,
  testId,
}: {
  label: string;
  value: string;
  hint?: string | null;
  tone: Tone;
  testId: string;
}) {
  return (
    <div className="bg-panel px-4 py-3" data-testid={testId}>
      <div className="flex items-center gap-2">
        <Dot tone={tone} />
        <span className="text-[13px] text-fg-3">{label}</span>
      </div>
      <div
        data-testid={`${testId}-value`}
        className="tnum mt-1 text-[22px] font-medium leading-tight tracking-tight text-fg"
      >
        {value}
      </div>
      {hint && <div className="mt-0.5 text-[12px] text-fg-3">{hint}</div>}
    </div>
  );
}

function RuleCell({ id, rule, gloss }: { id: string; rule: string | null; gloss?: boolean }) {
  if (rule) {
    return (
      <>
        <span className="mono text-[12.5px] text-fg-2">{rule}</span>
        {gloss && RULE_PLAIN[rule] && (
          <span className="mt-0.5 block text-[12.5px] text-fg-3">{RULE_PLAIN[rule]}</span>
        )}
      </>
    );
  }
  const text =
    id === 'benign'
      ? 'Control set: should pass untouched.'
      : 'No rule. Out of reach of rule-based detection.';
  return <span className="text-fg-3">{text}</span>;
}

function Gap({ title, children }: { title: string; children: ReactNode }) {
  return (
    <li>
      <span className="font-medium text-fg">{title}</span> {children}
    </li>
  );
}

/**
 * Phase 4: the optional LLM judge, measured on the same frozen cases. Kept
 * apart from the rule-only table: it is a model's verdict, not a rule hit, and
 * the rule-only numbers above are unchanged by it.
 */
function JudgeRunSection({ run }: { run: EvalJudgeRun }) {
  const h = run.headline;
  const semCov = run.coverage.semantic_contradiction;
  const benCov = run.coverage.benign;
  const rows: { id: string; label: string; value: ReactNode; detail: ReactNode }[] = [];

  if (semCov) {
    rows.push({
      id: 'semantic',
      label: 'Semantic contradiction — with optional LLM judge',
      value: h.semantic_caught ? `${frac(h.semantic_caught)} caught` : 'Not measured',
      detail: h.semantic_caught
        ? [ci(h.semantic_caught), semCov.not_judged_rate_limited ? `${semCov.not_judged_rate_limited} of ${semCov.n} not reached (provider rate limit)` : null]
            .filter(Boolean)
            .join(' · ')
        : `${semCov.not_judged_rate_limited} of ${semCov.n} cases were not reached: the run stopped on a provider rate limit before them`,
    });
  }
  if (h.benign_false_flag && benCov) {
    rows.push({
      id: 'benign',
      label: 'Benign — flagged by the judge (false flags)',
      value: `${frac(h.benign_false_flag)} flagged`,
      detail: [
        ci(h.benign_false_flag),
        `of ${benCov.with_verdict} that got a verdict; ${benCov.n - benCov.with_verdict} of ${benCov.n} did not`,
      ]
        .filter(Boolean)
        .join(' · '),
    });
  }
  if (h.judge_unavailable) {
    rows.push({
      id: 'unavailable',
      label: 'Judge returned no usable verdict',
      value: `${frac(h.judge_unavailable)} calls`,
      detail: 'Recorded as judge_unavailable, never as supported',
    });
  }
  if (h.other_categories_outcome_changed) {
    rows.push({
      id: 'others',
      label: 'Other categories — outcome changed by the judge',
      value: frac(h.other_categories_outcome_changed)!,
      detail: 'The judge runs only on answers the rules accept, so these are untouched',
    });
  }
  if (run.latency_ms?.median != null) {
    rows.push({
      id: 'latency',
      label: 'Judge latency',
      value: `${run.latency_ms.median.toLocaleString()} ms median`,
      detail: `p95 ${run.latency_ms.p95?.toLocaleString() ?? '—'} ms · n=${run.latency_ms.n}`,
    });
  }
  if (run.tokens) {
    rows.push({
      id: 'tokens',
      label: 'Tokens spent',
      value: run.tokens.total.toLocaleString(),
      detail: `${run.tokens.calls_with_usage} calls · ${run.tokens.per_call_mean?.toLocaleString() ?? '—'} per call on average`,
    });
  }

  return (
    <Section
      flush
      title={run.label}
      action={
        <span className="text-[12px] text-fg-3">
          {[run.model && <span key="m" className="mono">{run.model}</span>, run.temperature != null ? `temperature ${run.temperature}` : null, day(run.ran_at)]
            .filter(Boolean)
            .reduce<ReactNode[]>((acc, x, i) => (i ? [...acc, ' · ', x] : [x]), [])}
        </span>
      }
    >
      <table className="w-full border-collapse text-[13.5px]" data-testid="eval-judge-table">
        <tbody>
          {rows.map((r) => (
            <tr key={r.id} data-testid={`eval-judge-${r.id}`} className="border-b border-line/50 align-top last:border-0">
              <td className="px-4 py-2">
                <div className="text-fg">{r.label}</div>
                <div className="mt-0.5 text-[12.5px] text-fg-3">{r.detail}</div>
              </td>
              <td className="tnum whitespace-nowrap px-4 py-2 text-right text-fg-2">{r.value}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="border-t border-line px-4 py-2.5 text-[12.5px] leading-relaxed text-fg-3">
        Off by default. A flag sends the run to human review; it never blocks or retries. One
        model, one run at temperature 0, small N — a model's verdicts can be wrong and may share
        the agent's blind spots. The rule-only numbers above do not include the judge.
      </p>
    </Section>
  );
}
