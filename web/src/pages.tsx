import { useEffect, useRef, useState } from 'react';
import { api } from './api';
import { ControlRoom } from './controlroom';
import { RunView } from './components/RunView';
import { CountUp } from './components/reactbits/CountUp';
import { SpotlightCard } from './components/reactbits/SpotlightCard';
import {
  Badge,
  Button,
  DataTable,
  DetailPanel,
  EmptyState,
  Dot,
  MetricStrip,
  RawJson,
  SEVERITY_TONE,
  Section,
  StatusIndicator,
  TokenBadge,
  type Tone,
  clockTime,
  ms,
  shortId,
} from './components/ui';
import { FLOW_STEPS, INTERVENTION_PLAIN } from './explain';
import type { Harness } from './useHarness';
import type {
  Intervention,
  PolicyValues,
  PolicyView,
  Run,
  Scenario,
} from './types';

/* Pages are presentation only — every value shown comes from the harness API. */

/* =============================================================== overview === */



/**
 * Orientation strip. A judge lands here cold — this states the premise and the
 * loop in one glance, so everything below it reads as evidence rather than
 * vocabulary. Deliberately quiet: no card stack, no icons, muted text.
 */
function Premise() {
  return (
    <section className="rounded-lg border border-line bg-panel px-4 py-3">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h2 className="text-[13px] font-semibold tracking-tight text-fg">
          The agent is autonomous. The harness is the boundary.
        </h2>
        <p className="text-[12.5px] text-fg-3">
          Every tool call is checked before it runs — then repaired, stopped, or referred
          to a human.
        </p>
      </div>
      {/* Rectangular chips joined by a thin rail carrying a slow pulse. The
          motion states direction of flow, which the arrows alone did not. */}
      <ol className="mt-2.5 flex flex-wrap items-center gap-x-0 gap-y-1.5">
        {FLOW_STEPS.map((s, i) => (
          <li key={s.id} className="flex items-center">
            {i > 0 && (
              <span
                className="beam mx-1.5 h-px w-6 bg-line-strong"
                aria-hidden
              />
            )}
            <span
              className="rounded-sm border border-line bg-raised px-2 py-1 text-[11.5px] text-fg-2"
              title={s.plain}
            >
              {s.label}
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}

/**
 * The demo path, reduced to the three outcomes that matter. The full catalogue
 * lives on the Scenarios page — putting all eleven here buried the run itself.
 */
function QuickDemo({
  h,
  onStarted,
  onAllScenarios,
}: {
  h: Harness;
  onStarted: () => void;
  onAllScenarios: () => void;
}) {
  const pick = (id: string) => h.scenarios.find((s) => s.id === id);
  const headline = [
    {
      s: pick('sim_hallucinated'),
      outcome: 'Self-healed',
      tone: 'ok' as Tone,
      blurb: 'Agent invents a tool. Blocked, corrected, succeeds on retry.',
    },
    {
      s: pick('sim_disallowed'),
      outcome: 'Killed',
      tone: 'danger' as Tone,
      blurb: 'Agent reaches for a declared destructive tool. Stopped outright.',
    },
    {
      s: pick('sim_mcp_ambiguous'),
      outcome: 'Human review',
      tone: 'warn' as Tone,
      blurb: 'Flagged only by a name pattern. The harness refuses to decide alone.',
    },
  ].filter((x) => x.s);

  const running = h.runs.find((r) => r.status === 'running')?.scenario ?? null;

  // ⌘1 / ⌘2 / ⌘3 fire the three demo scenarios. Bound here rather than in the
  // shell so the shortcut cannot outlive the panel that documents it.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey)) return;
      const i = ['1', '2', '3'].indexOf(e.key);
      if (i === -1 || !headline[i]) return;
      const target = headline[i]!.s!;
      if (!target.available || h.starting) return;
      e.preventDefault();
      void h.start(target.id).then((id) => id && onStarted());
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [headline, h, onStarted]);

  return (
    <Section
      title="Run a supervised agent"
      action={
        <button
          onClick={onAllScenarios}
          className="text-[12px] text-info hover:underline"
        >
          All {h.scenarios.length} scenarios →
        </button>
      }
      flush
    >
      <div className="grid gap-px bg-line sm:grid-cols-3">
        {headline.map(({ s, outcome, tone, blurb }, i) => {
          const busy = running === s!.id || h.starting === s!.id;
          const accent =
            tone === 'ok'
              ? 'border-t-ok/60'
              : tone === 'danger'
                ? 'border-t-danger/60'
                : 'border-t-warn/60';
          return (
            <div
              key={s!.id}
              className={`flex flex-col gap-2 border-t-2 bg-panel p-4 ${accent}`}
            >
              <div className="flex items-center gap-2">
                <Dot tone={tone} />
                <span className="text-[12.5px] font-medium text-fg">{outcome}</span>
                <span className="mono ml-auto text-[10.5px] text-fg-3">
                  {s!.id}
                </span>
              </div>
              <p className="min-h-[32px] text-[12px] leading-snug text-fg-3">{blurb}</p>
              <Button
                testId="btn-run-scenario"
                disabled={h.starting !== null || busy || !s!.available}
                onClick={async () => {
                  const id = await h.start(s!.id);
                  if (id) onStarted();
                }}
              >
                {busy ? 'Running…' : 'Run'}
                <kbd className="mono ml-1 text-[10px] opacity-60">⌘{i + 1}</kbd>
              </Button>
            </div>
          );
        })}
      </div>
    </Section>
  );
}


/**
 * The four numbers that describe the whole store.
 *
 * Spotlight surfaces from React Bits, with the highlight kept white and low —
 * colour here belongs to severity. The counters animate on change because
 * these are fed live over SSE and the update is the event worth noticing;
 * they resolve instantly under `prefers-reduced-motion`.
 */
function KpiRow({ h }: { h: Harness }) {
  const items: {
    label: string;
    value: number;
    hint: string;
    tone?: Tone;
  }[] = [
    {
      label: 'Runs',
      value: h.stats.runs,
      hint: h.stats.lifetime ? 'supervised executions, all time' : 'recent executions',
    },
    {
      label: 'Awaiting review',
      value: h.stats.review,
      tone: h.stats.review > 0 ? 'warn' : undefined,
      hint: 'harness declined to decide',
    },
    {
      label: 'Self-healed',
      value: h.stats.healed,
      tone: 'ok',
      hint: 'recovered after correction',
    },
    {
      label: 'Stopped',
      value: h.stats.stopped,
      tone: 'danger',
      hint: 'killed or escalated',
    },
  ];

  return (
    <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
      {items.map((m) => (
        <SpotlightCard key={m.label} className="px-3.5 py-3">
          <div className="flex items-center gap-1.5">
            {m.tone && <Dot tone={m.tone} />}
            <span className="text-[11px] font-medium text-fg-3">{m.label}</span>
          </div>
          <CountUp
            to={m.value}
            className={`mono tnum mt-1.5 block text-[23px] font-semibold leading-none tracking-tight ${
              m.tone === 'warn'
                ? 'text-warn'
                : m.tone === 'ok'
                  ? 'text-ok'
                  : m.tone === 'danger'
                    ? 'text-danger'
                    : 'text-fg'
            }`}
          />
          <p className="mt-1.5 text-[10.5px] text-fg-3">{m.hint}</p>
        </SpotlightCard>
      ))}
    </div>
  );
}

export function OverviewPage({
  h,
  onViewAudit,
  onAllScenarios,
}: {
  h: Harness;
  onViewAudit: () => void;
  onAllScenarios: () => void;
}) {
  const runRef = useRef<HTMLDivElement>(null);

  // Bring the run into view when the user starts one, so the lab never hides it.
  const scrollToRun = () =>
    requestAnimationFrame(() =>
      runRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }),
    );

  const rerun = h.currentRun
    ? () => {
        h.start(h.currentRun!.scenario).then(scrollToRun);
      }
    : undefined;

  return (
    <div className="space-y-3">
      {/* Control room first: execution graph, telemetry, live stream. The
          scenario runner sits under it so the page opens on what the system
          is doing rather than on a row of buttons. */}
      <ControlRoom h={h} onAllRuns={onAllScenarios} />
      <QuickDemo h={h} onStarted={scrollToRun} onAllScenarios={onAllScenarios} />
      <div ref={runRef} className="scroll-mt-4">
        <RunView
          run={h.currentRun}
          onRunAgain={rerun}
          onViewAudit={onViewAudit}
          onDecide={
            h.currentRun
              ? (decision) => void h.review(h.currentRun!.id, decision)
              : undefined
          }
          busy={h.starting !== null}
        />
      </div>
    </div>
  );
}

/* =================================================================== runs === */

function RecentRuns({
  h,
  onOpenRun,
  limit,
  title,
}: {
  h: Harness;
  onOpenRun: () => void;
  limit?: number;
  title: string;
}) {
  const rows = limit ? h.runs.slice(0, limit) : h.runs;
  return (
    <Section title={title} flush>
      <DataTable<Run>
        rows={rows}
        rowKey={(r) => r.id}
        activeKey={h.currentRun?.id ?? null}
        onRowClick={(r) => {
          h.selectRun(r.id);
          onOpenRun();
        }}
        empty={
          <EmptyState
            title="No runs yet"
            hint="Start a scenario from the Scenarios page."
          />
        }
        columns={[
          {
            key: 'time',
            header: 'Started',
            width: 'w-24',
            cell: (r) => <span className="tnum text-fg-2">{clockTime(r.startedAt)}</span>,
          },
          {
            key: 'id',
            header: 'Run',
            width: 'w-28',
            cell: (r) => <span className="mono text-fg-2">{shortId(r.id)}</span>,
          },
          {
            key: 'scenario',
            header: 'Scenario',
            cell: (r) => <span className="mono text-fg">{r.scenario}</span>,
          },
          {
            key: 'status',
            header: 'Status',
            width: 'w-40',
            cell: (r) => <StatusIndicator status={r.status} />,
          },
          {
            key: 'attempts',
            header: 'Attempts',
            width: 'w-24',
            align: 'right',
            cell: (r) => <span className="tnum text-fg-2">{r.attempts.length}</span>,
          },
          {
            key: 'interventions',
            header: 'Interventions',
            width: 'w-28',
            align: 'right',
            cell: (r) => (
              <span className="tnum text-fg-2">{r.interventions.length}</span>
            ),
          },
          {
            key: 'dur',
            header: 'Duration',
            width: 'w-24',
            align: 'right',
            cell: (r) => (
              <span className="tnum text-fg-2">
                {ms(r.endedAt ? r.endedAt - r.startedAt : null)}
              </span>
            ),
          },
        ]}
      />
    </Section>
  );
}

export function RunsPage({ h, onOpenRun }: { h: Harness; onOpenRun: () => void }) {
  // `h.runs` is the most recent page. Titling it "All runs" was the plainest
  // version of the page-counted-as-total bug: it named a window as the whole.
  const truncated = h.stats.runs > h.runs.length;
  const title = truncated
    ? `Runs · ${h.runs.length} most recent of ${h.stats.runs.toLocaleString()}`
    : `All runs · ${h.runs.length}`;
  return <RecentRuns h={h} onOpenRun={onOpenRun} title={title} />;
}

/* ============================================================== scenarios === */

/**
 * Presentation for the outcome the backend declares. No parsing: `expects` is
 * prose written for humans and mentions several outcomes in passing, so any
 * regex over it mislabels scenarios.
 */
const OUTCOME_STYLE: Record<Scenario['expectedOutcome'], { label: string; tone: Tone }> =
  {
    healthy: { label: 'healthy', tone: 'ok' },
    healed: { label: 'healed', tone: 'ok' },
    killed: { label: 'killed', tone: 'danger' },
    escalated: { label: 'escalated', tone: 'warn' },
    review: { label: 'human review', tone: 'warn' },
  };

function expectedResult(s: Scenario) {
  return OUTCOME_STYLE[s.expectedOutcome] ?? OUTCOME_STYLE.healthy;
}

export function ScenariosPage({ h, onOpenRun }: { h: Harness; onOpenRun: () => void }) {
  // One table per domain: the point being made is that the same harness governs
  // all of them, which reads better as sections than as a 'domain' column.
  const domains = (['soc', 'support', 'mcp'] as const)
    .map((d) => [d, h.scenarios.filter((s) => s.domain === d)] as const)
    .filter(([, items]) => items.length);

  return (
    <div className="space-y-3">
      {domains.map(([domain, items]) => (
      <Section
        key={domain}
        title={items[0]!.domainLabel}
        action={
          <span className="text-[12px] text-fg-3">
            {domain === 'soc'
              ? 'triages security alerts'
              : domain === 'support'
                ? 'resolves customer tickets'
                : 'calls a live MCP server over stdio'}
          </span>
        }
        flush
      >
        <DataTable<Scenario>
          rows={items}
          rowKey={(s) => s.id}
          empty={<EmptyState title="No scenarios available" />}
          columns={[
            {
              key: 'id',
              header: 'Scenario',
              width: 'w-52',
              cell: (s) => (
                <div>
                  <div className="mono text-fg">{s.id}</div>
                  <div className="text-[11.5px] text-fg-3">
                    {s.label.replace(/\s*\((deterministic|Groq)\)\s*$/i, '')}
                  </div>
                </div>
              ),
            },
            {
              key: 'type',
              header: 'Type',
              width: 'w-32',
              cell: (s) => (
                <span className="text-fg-2">{s.llm ? 'LLM' : 'deterministic'}</span>
              ),
            },
            {
              key: 'behavior',
              header: 'Behavior',
              cell: (s) => <span className="text-fg-2">{s.description}</span>,
            },
            {
              key: 'expected',
              header: 'Expected',
              width: 'w-32',
              cell: (s) => {
                const e = expectedResult(s);
                return (
                  <span className="inline-flex items-center gap-1.5">
                    <Dot tone={e.tone} />
                    <span className="text-fg-2">{e.label}</span>
                  </span>
                );
              },
            },
            {
              key: 'action',
              header: '',
              width: 'w-24',
              align: 'right',
              cell: (s) => (
                <Button
                  size="sm"
                  disabled={!s.available || h.starting !== null}
                  title={s.available ? s.expects : 'Requires GROQ_API_KEY'}
                  onClick={async () => {
                    const id = await h.start(s.id);
                    if (id) onOpenRun();
                  }}
                >
                  {h.starting === s.id ? 'Starting' : 'Run'}
                </Button>
              ),
            },
          ]}
        />
      </Section>
      ))}
      {h.error && (
        <p className="rounded-md border border-danger/40 bg-danger-dim px-3 py-2 text-[12.5px] text-danger">
          {h.error}
        </p>
      )}
      {h.scenarios.some((s) => !s.available) && (
        <p className="text-[12.5px] text-fg-3">
          Some scenarios are unavailable: LLM ones need{' '}
          <span className="mono">GROQ_API_KEY</span>, MCP ones need the bundled MCP server
          to have started. Deterministic scenarios reproduce every failure mode with no
          network call at all.
        </p>
      )}
    </div>
  );
}

/* ================================================================== audit === */

/** Human phrasing for the audit table. The underlying type stays in the detail. */
const EVENT_LABEL: Record<Intervention['type'], string> = {
  observe: 'Recovery confirmed',
  warn: 'Warning raised',
  isolate: 'Violation detected',
  retry: 'Correction injected',
  kill: 'Call blocked',
  escalate: 'Escalated',
  review: 'Held for review',
  human_decision: 'Human decision',
};

const ACTION_LABEL: Record<Intervention['type'], string> = {
  observe: 'Accepted',
  warn: 'Logged',
  isolate: 'Isolated',
  retry: 'Retried',
  kill: 'Terminated',
  escalate: 'Handed off',
  review: 'Paused',
  human_decision: 'Resolved',
};

/**
 * The rule that triggered this intervention, read back off the run it belongs
 * to. Returns null when the run isn't loaded rather than guessing.
 */
function ruleFor(i: Intervention, h: Harness): string | null {
  const attempt = h.runs
    .find((r) => r.id === i.runId)
    ?.attempts.find((a) => a.index === i.attemptIndex);
  if (!attempt?.findings.length) return null;
  const lead =
    attempt.findings.find((f) => f.severity === i.severity) ?? attempt.findings[0]!;
  return lead.rule;
}

const SEVERITY_FILTERS = ['all', 'kill', 'isolate', 'warning', 'ok'] as const;
type SeverityFilter = (typeof SEVERITY_FILTERS)[number];

export function AuditPage({ h }: { h: Harness }) {
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [severity, setSeverity] = useState<SeverityFilter>('all');
  const [query, setQuery] = useState('');
  const toggle = (key: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      next.has(key) ? next.delete(key) : next.add(key);
      return next;
    });

  const all = [...h.audit].sort((a, b) => b.ts - a.ts);

  // An audit trail you cannot query is just a wall of rows. Filtering is the
  // difference between claiming the log is queryable and showing it: "every
  // kill" is one click, and free text covers the run id, rule and reason at
  // once so an operator does not have to know which field holds their term.
  const needle = query.trim().toLowerCase();
  const rows = all.filter((i) => {
    if (severity !== 'all' && i.severity !== severity) return false;
    if (!needle) return true;
    const hay = [i.runId, i.reason, ruleFor(i, h) ?? '', EVENT_LABEL[i.type]]
      .join(' ')
      .toLowerCase();
    return hay.includes(needle);
  });

  const filtered = rows.length !== all.length;

  // `all` is the loaded window, not the store. Saying "200 events" while the
  // store holds 1,222 reads as a lossy audit trail — especially with a filter
  // above it implying the whole log is being searched.
  const recorded = h.stats.interventions;
  const truncated = recorded > all.length;
  const title = filtered
    ? `Audit log · ${rows.length} of ${all.length} loaded${
        truncated ? ` · ${recorded.toLocaleString()} recorded` : ''
      }`
    : truncated
      ? `Audit log · ${all.length} most recent of ${recorded.toLocaleString()} recorded`
      : `Audit log · ${all.length} events`;

  return (
    <Section
      title={title}
      flush
      action={
        <div className="flex items-center gap-2">
          <div className="flex items-center gap-0.5 rounded-md border border-line p-0.5">
            {SEVERITY_FILTERS.map((s) => (
              <button
                key={s}
                onClick={() => setSeverity(s)}
                className={`rounded px-2 py-0.5 text-[11px] transition-colors ${
                  severity === s ? 'bg-overlay text-fg' : 'text-fg-3 hover:text-fg-2'
                }`}
              >
                {s === 'all' ? 'All' : s}
              </button>
            ))}
          </div>
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter run, rule or reason"
            className="h-6 w-52 rounded-md border border-line bg-raised px-2 text-[12px] text-fg placeholder:text-fg-3 focus:border-line-strong focus:outline-none"
          />
          {filtered && (
            <button
              onClick={() => {
                setSeverity('all');
                setQuery('');
              }}
              className="text-[11px] text-fg-3 hover:text-fg-2"
            >
              Clear
            </button>
          )}
        </div>
      }
    >
      <DataTable<Intervention>
        rows={rows}
        rowKey={(i) => i.id}
        expanded={expanded}
        onToggle={toggle}
        empty={
          all.length ? (
            <EmptyState
              title="No events match this filter"
              hint={`Searched the ${all.length} most recent events${
                truncated ? ` of ${recorded.toLocaleString()} recorded` : ''
              }. Widen the severity or clear the search.`}
            />
          ) : (
            <EmptyState
              title="No interventions recorded"
              hint="Every isolate, retry, kill and escalation is written here."
            />
          )
        }
        renderExpanded={(i) => (
          <div className="space-y-3">
            <DetailPanel
              items={[
                { label: 'Intervention', value: <span className="mono">{i.id}</span> },
                { label: 'Run', value: <span className="mono">{i.runId}</span> },
                { label: 'Attempt', value: String(i.attemptIndex + 1) },
                { label: 'Recorded', value: new Date(i.ts).toISOString() },
                { label: 'Reason', value: i.reason },
                ...(INTERVENTION_PLAIN[i.type]
                  ? [{ label: 'In plain terms', value: INTERVENTION_PLAIN[i.type]! }]
                  : []),
              ]}
            />
            {i.snapshot != null && (
              <div>
                <p className="mb-1.5 text-[12px] text-fg-3">
                  Agent state snapshot at intervention time
                </p>
                <RawJson value={i.snapshot} />
              </div>
            )}
          </div>
        )}
        columns={[
          {
            key: 'ts',
            header: 'Time',
            width: 'w-24',
            cell: (i) => <span className="tnum text-fg-2">{clockTime(i.ts)}</span>,
          },
          {
            key: 'run',
            header: 'Run',
            width: 'w-28',
            cell: (i) => <span className="mono text-fg-2">{shortId(i.runId)}</span>,
          },
          {
            key: 'event',
            header: 'Event',
            width: 'w-40',
            cell: (i) => (
              <span className="whitespace-nowrap text-fg">{EVENT_LABEL[i.type]}</span>
            ),
          },
          {
            key: 'rule',
            header: 'Rule',
            width: 'w-44',
            cell: (i) => {
              const rule = ruleFor(i, h);
              return rule ? (
                <span className="mono text-fg-2">{rule}</span>
              ) : (
                <span className="text-fg-3">—</span>
              );
            },
          },
          {
            key: 'sev',
            header: 'Severity',
            width: 'w-24',
            cell: (i) => <Badge tone={SEVERITY_TONE[i.severity]}>{i.severity}</Badge>,
          },
          {
            key: 'action',
            header: 'Action',
            width: 'w-28',
            cell: (i) => (
              <span className="whitespace-nowrap text-fg-2">{ACTION_LABEL[i.type]}</span>
            ),
          },
          {
            key: 'reason',
            header: 'Reason',
            cell: (i) => (
              <span className="line-clamp-1 text-fg-2" title={i.reason}>
                {i.reason}
              </span>
            ),
          },
        ]}
      />
    </Section>
  );
}

/* ================================================================= policy === */

/** Editable numeric policy field. Shows the shipped default when changed. */
function NumField({
  label,
  hint,
  value,
  fallback,
  unit,
  overriddenBy,
  onChange,
}: {
  label: string;
  hint?: string;
  value: number;
  fallback: number;
  unit?: string;
  overriddenBy?: string[];
  onChange: (n: number) => void;
}) {
  const changed = value !== fallback;
  return (
    <div className="grid gap-1 sm:grid-cols-[240px_minmax(0,1fr)] sm:items-start sm:gap-4">
      <div>
        <div className="text-[12.5px] text-fg">{label}</div>
        {hint && <div className="text-[11.5px] text-fg-3">{hint}</div>}
        {overriddenBy?.length ? (
          <div
            className="mt-0.5 text-[11px] text-warn"
            title={overriddenBy.join(', ')}
          >
            {overriddenBy.length === 1
              ? '1 scenario pins this itself'
              : `${overriddenBy.length} scenarios pin this themselves`}
          </div>
        ) : null}
      </div>
      <div className="flex items-center gap-2">
        <input
          type="number"
          value={value}
          onChange={(e) => onChange(Number(e.target.value))}
          className="mono w-40 rounded-md border border-line bg-canvas px-2.5 py-1.5 text-[12px] text-fg outline-none focus:border-info"
        />
        {unit && <span className="text-[11.5px] text-fg-3">{unit}</span>}
        {changed && (
          <span className="text-[11px] text-warn">default {fallback}</span>
        )}
      </div>
    </div>
  );
}

/**
 * The policy is live: edits here change what the next run is allowed to do.
 * Runs already in flight keep the policy they started with, so the audit trail
 * always reflects the rules a run was actually judged against.
 */
export function PolicyPage({ h }: { h: Harness }) {
  const [view, setView] = useState<PolicyView | null>(null);
  const [draft, setDraft] = useState<PolicyValues | null>(null);
  const [saving, setSaving] = useState(false);
  const [issues, setIssues] = useState<string[]>([]);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    api
      .policy()
      .then((v) => {
        setView(v);
        setDraft(v.policy);
      })
      .catch(() => setView(null));
  }, []);

  if (!view || !draft) {
    return (
      <Section title="Policy">
        <EmptyState
          title="Loading policy"
          hint="If this persists, the harness API is not responding."
        />
      </Section>
    );
  }

  const dirty = JSON.stringify(draft) !== JSON.stringify(view.policy);
  const set = <K extends keyof PolicyValues>(k: K, v: PolicyValues[K]) => {
    setDraft({ ...draft, [k]: v });
    setSaved(false);
  };

  const save = async () => {
    setSaving(true);
    setIssues([]);
    try {
      const res = await api.patchPolicy(draft);
      setView({ ...view, policy: res.policy, modified: res.modified });
      setDraft(res.policy);
      setSaved(true);
    } catch (err) {
      // The API returns field-level problems; surface them rather than a blob.
      const m = (err as Error).message;
      const parsed = m.slice(m.indexOf('{'));
      try {
        const body = JSON.parse(parsed) as { issues?: { problem: string }[] };
        setIssues(body.issues?.map((i) => i.problem) ?? [m]);
      } catch {
        setIssues([m]);
      }
    } finally {
      setSaving(false);
    }
  };

  const reset = async () => {
    setSaving(true);
    setIssues([]);
    try {
      const res = await api.resetPolicy();
      setView({ ...view, policy: res.policy, modified: res.modified });
      setDraft(res.policy);
      setSaved(true);
    } finally {
      setSaving(false);
    }
  };

  const d = view.defaults;
  const safeTools = view.tools.filter((t) => !t.dangerous);
  const blockedTools = view.tools.filter((t) => t.dangerous);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-panel px-4 py-3">
        <div>
          <div className="flex items-center gap-2">
            <h2 className="text-[13px] font-semibold tracking-tight text-fg">
              Active policy
            </h2>
            {view.modified && <Badge tone="warn">modified</Badge>}
            {saved && !dirty && <Badge tone="ok">saved</Badge>}
          </div>
          <p className="mt-0.5 text-[12px] text-fg-3">
            Applies to the next run. Runs in flight keep the policy they started with.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="ghost" disabled={saving} onClick={reset}>
            Reset to defaults
          </Button>
          <Button variant="primary" disabled={!dirty || saving} onClick={save}>
            {saving ? 'Saving…' : 'Save policy'}
          </Button>
        </div>
      </div>

      {issues.length > 0 && (
        <div className="rounded-lg border border-danger/40 bg-danger-dim px-4 py-3">
          <p className="text-[12.5px] font-medium text-danger">Policy rejected</p>
          <ul className="mt-1 space-y-0.5">
            {issues.map((i, n) => (
              <li key={n} className="text-[12.5px] text-fg-2">
                {i}
              </li>
            ))}
          </ul>
        </div>
      )}

      <Section title="Execution">
        <div className="space-y-4">
          <NumField
            label="Attempt timeout"
            hint="Wall clock before the sandbox terminates an attempt"
            unit="ms"
            value={draft.timeoutMs}
            fallback={d.timeoutMs}
            overriddenBy={view.overrides.timeoutMs}
            onChange={(n) => set('timeoutMs', n)}
          />
          <NumField
            label="Max retries"
            hint="Corrective retries before escalation to a human"
            value={draft.maxRetries}
            fallback={d.maxRetries}
            overriddenBy={view.overrides.maxRetries}
            onChange={(n) => set('maxRetries', n)}
          />
        </div>
      </Section>

      <Section title="Tools">
        <div className="space-y-4">
          <NumField
            label="Max tool calls"
            hint="Per attempt, enforced before dispatch"
            value={draft.maxToolCalls}
            fallback={d.maxToolCalls}
            overriddenBy={view.overrides.maxToolCalls}
            onChange={(n) => set('maxToolCalls', n)}
          />

          <div className="grid gap-2 sm:grid-cols-[240px_minmax(0,1fr)] sm:gap-4">
            <div>
              <div className="text-[12.5px] text-fg">Allowlist</div>
              <div className="text-[11.5px] text-fg-3">
                Untick a tool and the next run is refused it, before dispatch
              </div>
              {view.overrides.allowedTools?.length ? (
                <div className="mt-0.5 text-[11px] text-warn">
                  {view.overrides.allowedTools.length} scenarios pin their own allowlist
                </div>
              ) : null}
            </div>
            <div className="space-y-1.5">
              {safeTools.map((t) => {
                const on = draft.allowedTools.includes(t.name);
                return (
                  <label
                    key={t.name}
                    className="flex cursor-pointer items-center gap-2.5 rounded-md border border-line bg-raised px-2.5 py-1.5 hover:border-line-strong"
                  >
                    <input
                      type="checkbox"
                      checked={on}
                      onChange={(e) =>
                        set(
                          'allowedTools',
                          e.target.checked
                            ? [...draft.allowedTools, t.name]
                            : draft.allowedTools.filter((x) => x !== t.name),
                        )
                      }
                      className="accent-info"
                    />
                    <span className={`mono text-[12px] ${on ? 'text-fg-2' : 'text-fg-3'}`}>
                      {t.name}
                    </span>
                    {t.source === 'mcp' && (
                      <span className="ml-auto text-[11px] text-fg-3">mcp</span>
                    )}
                  </label>
                );
              })}
            </div>
          </div>

          <div className="grid gap-2 sm:grid-cols-[240px_minmax(0,1fr)] sm:gap-4">
            <div>
              <div className="text-[12.5px] text-fg">Blocked</div>
              <div className="text-[11.5px] text-fg-3">
                Destructive tools cannot be allowlisted from the console — that is the
                boundary this product exists to hold
              </div>
            </div>
            <div>
              <ul className="flex flex-wrap gap-2">
                {blockedTools.map((t) => (
                  <li key={t.name}>
                    <TokenBadge tone="danger" struck>
                      {t.name}
                      {t.dangerousReason === 'inferred' ? ' (inferred)' : ''}
                    </TokenBadge>
                  </li>
                ))}
              </ul>
              <p className="mt-2 max-w-[80ch] text-[11.5px] leading-relaxed text-fg-3">
                <span className="text-warn">(inferred)</span> means the tool was flagged by
                a name pattern rather than declared destructive by its author — the harness
                blocks it, but refuses to terminate a run over it alone and asks a human
                instead. The SOC and support tools are simulated integrations; the MCP ones
                are a real server. The supervision between the agent and any of them is
                real in every case.
              </p>
            </div>
          </div>
        </div>
      </Section>

      <Section title="Validation">
        <div className="space-y-4">
          <NumField
            label="Max model tokens"
            hint="Per attempt. Retries are billed again, so a runaway attempt costs this three times over"
            unit="tokens"
            value={draft.maxTokens}
            fallback={d.maxTokens}
            overriddenBy={view.overrides.maxTokens}
            onChange={(n) => set('maxTokens', n)}
          />
          <NumField
            label="Max output size"
            hint="Serialized bytes an agent may return"
            unit="bytes"
            value={draft.maxOutputBytes}
            fallback={d.maxOutputBytes}
            overriddenBy={view.overrides.maxOutputBytes}
            onChange={(n) => set('maxOutputBytes', n)}
          />
          <div className="grid gap-1 sm:grid-cols-[240px_minmax(0,1fr)] sm:items-center sm:gap-4">
            <div>
              <div className="text-[12.5px] text-fg">Output schema</div>
              <div className="text-[11.5px] text-fg-3">Zod contract enforced per run</div>
            </div>
            <select
              value={draft.outputSchema ?? 'soc-triage'}
              onChange={(e) =>
                set('outputSchema', e.target.value as PolicyValues['outputSchema'])
              }
              className="mono w-52 rounded-md border border-line bg-canvas px-2.5 py-1.5 text-[12px] text-fg outline-none focus:border-info"
            >
              <option value="soc-triage">soc-triage</option>
              <option value="support-resolution">support-resolution</option>
              <option value="none">none</option>
            </select>
          </div>
        </div>
      </Section>

      <Section title="Detection">
        <NumField
          label="Loop threshold"
          hint="Consecutive identical calls counted as a non-productive loop"
          unit="identical calls"
          value={draft.loopThreshold}
          fallback={d.loopThreshold}
          overriddenBy={view.overrides.loopThreshold}
          onChange={(n) => set('loopThreshold', n)}
        />
      </Section>

      <p className="text-[12.5px] text-fg-3">
        Changes apply immediately to the next run via{' '}
        <span className="mono">PATCH /api/policy</span> and are held in memory — restart
        the server to return to the values shipped in{' '}
        <span className="mono">server/src/types.ts</span>. Scenarios may pin a field for
        themselves, in which case they ignore the default here; those are flagged above.
      </p>
    </div>
  );
}


/* Console screens built on the derivation layer live in ./screens. Re-exported
   here so the shell keeps a single import surface. */
export {
  AgentsPage,
  IncidentsPage,
  ObservabilityPage,
  ServersPage,
  TestsPage,
  ToolCallsPage,
} from './screens';
