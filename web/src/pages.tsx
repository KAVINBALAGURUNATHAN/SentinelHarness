import { useEffect, useState, type ReactNode } from 'react';
import { api } from './api';
import type { RouteId } from './App';
import { Telemetry } from './controlroom';
import { useUrlState } from './useUrlState';
import { RunView } from './components/RunView';
import { TestToolCall } from './components/TestToolCall';
import {
  Badge,
  Button,
  DataTable,
  DetailPanel,
  EmptyState,
  Dot,
  PageHeader,
  RawJson,
  SEVERITY_TONE,
  SearchInput,
  Section,
  Segmented,
  StatusIndicator,
  Toolbar,
  ToolbarSpacer,
  type Tone,
  clockTime,
  ms,
  shortId,
} from './components/ui';
import {
  INTERVENTION_PLAIN,
  RULE_PLAIN,
  SIDE_EFFECT_ORIGIN_PLAIN,
  SIDE_EFFECT_PLAIN,
  narrateRun,
} from './explain';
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
 * How the product works, as a static three-step diagram. Copy only — no
 * values — so there is nothing here the backend has to supply. Colour appears
 * on the outcome dots alone, matching the tones those outcomes carry on every
 * other screen.
 */
const OUTCOMES: { label: string; plain: string; tone: Tone }[] = [
  { label: 'Allowed', plain: 'the call runs as normal', tone: 'ok' },
  { label: 'Fixed and retried', plain: 'the agent is corrected and tries again', tone: 'ok' },
  { label: 'Blocked', plain: 'the run is stopped and escalated', tone: 'danger' },
  { label: 'Sent to a human', plain: 'ambiguous, so a person decides', tone: 'warn' },
];

function StepArrow() {
  return (
    <div className="hidden items-center justify-center text-line-strong lg:flex" aria-hidden>
      <svg viewBox="0 0 24 12" className="h-3 w-6" fill="none" stroke="currentColor" strokeWidth="1.4">
        <path d="M1 6h20M16 1.5 21 6l-5 4.5" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </div>
  );
}

function Step({ n, title, children }: { n: number; title: string; children: ReactNode }) {
  return (
    <div className="min-w-0 px-4 py-3">
      <p className="flex items-baseline gap-2 text-[13.5px] font-medium text-fg">
        <span className="text-[12px] font-normal text-fg-3">{n}</span>
        {title}
      </p>
      <div className="mt-1 pl-[18px] text-[13px] leading-relaxed text-fg-3">{children}</div>
    </div>
  );
}

function HowItWorks({ onViewAudit }: { onViewAudit: () => void }) {
  return (
    <section className="surface" aria-label="How Sentinel works">
      <div className="grid lg:grid-cols-[minmax(0,1fr)_32px_minmax(0,1fr)_32px_minmax(0,1.2fr)]">
        <Step n={1} title="Agent requests a tool call">
          The AI agent decides for itself which tool to use. Sentinel treats it as{' '}
          <span className="text-fg-2">untrusted</span>.
        </Step>
        <StepArrow />
        <Step n={2} title="Sentinel checks it against policy">
          Before anything runs: does the tool exist, is the agent allowed to use it, is
          it within budget?
        </Step>
        <StepArrow />
        <Step n={3} title="Sentinel acts on the result">
          <ul className="space-y-0.5">
            {OUTCOMES.map((o) => (
              <li key={o.label} className="flex min-w-0 items-center gap-2">
                <Dot tone={o.tone} />
                <span className="shrink-0 text-fg-2">{o.label}</span>
                <span className="truncate">— {o.plain}</span>
              </li>
            ))}
          </ul>
        </Step>
      </div>
      <p className="flex flex-wrap items-baseline gap-x-2 border-t border-line px-4 py-2 text-[12.5px] text-fg-3">
        Every decision is written to the audit log.
        <button onClick={onViewAudit} className="text-fg-2 hover:text-fg hover:underline">
          View audit log
        </button>
      </p>
    </section>
  );
}

/**
 * The three headline scenarios, one per outcome a visitor should see.
 * Descriptions are plain; the scenario id stays beside them as the real
 * identifier. All three are deterministic simulations — no model call.
 */
const TRY_IT = [
  { id: 'sim_hallucinated', plain: 'Agent invents a tool that doesn’t exist' },
  { id: 'sim_disallowed', plain: 'Agent tries to delete a firewall rule' },
  { id: 'sim_mcp_ambiguous', plain: 'Ambiguous action — a person decides' },
] as const;

const EXPECTED: Record<Scenario['expectedOutcome'], { label: string; tone: Tone }> = {
  healthy: { label: 'Allowed', tone: 'ok' },
  healed: { label: 'Fixed and retried', tone: 'ok' },
  killed: { label: 'Blocked', tone: 'danger' },
  escalated: { label: 'Blocked', tone: 'danger' },
  review: { label: 'Sent to a human', tone: 'warn' },
};

function TryIt({
  h,
  onOpenRun,
}: {
  h: Harness;
  onOpenRun: (id: string) => void;
}) {
  // The run started from this panel in this visit. Its result is shown inline;
  // the full record is one click away on the run's own page.
  const [tried, setTried] = useState<string | null>(null);
  const rows = TRY_IT.map((t) => ({ ...t, s: h.scenarios.find((s) => s.id === t.id) })).filter(
    (r) => r.s,
  );
  const run = tried ? h.runs.find((r) => r.id === tried) ?? null : null;
  const running = h.runs.find((r) => r.status === 'running')?.scenario ?? null;

  const start = async (id: string) => {
    const runId = await h.start(id);
    if (runId) setTried(runId);
  };

  // ⌘1 / ⌘2 / ⌘3 fire the three scenarios.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey)) return;
      const i = ['1', '2', '3'].indexOf(e.key);
      const target = rows[i]?.s;
      if (!target || !target.available || h.starting) return;
      e.preventDefault();
      void start(target.id);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  return (
    <Section
      title="Try it"
      action={
        <span className="text-[12.5px] text-fg-3">
          Simulated agents, no model calls
        </span>
      }
      flush
    >
      {rows.length === 0 ? (
        h.scenariosStatus === 'error' ? (
          <EmptyState
            title="Scenarios not loaded"
            hint="The runtime lists its scenarios at /api/scenarios. Check that the server is running, then reload."
          />
        ) : (
          <EmptyState
            title="Connecting to the runtime…"
            hint="The demo server sleeps when idle and can take up to a minute to wake. Scenarios appear here as soon as it answers."
          />
        )
      ) : (
        <ul className="divide-y divide-line/60">
          {rows.map(({ s, plain }) => {
            const e = EXPECTED[s!.expectedOutcome] ?? EXPECTED.healthy;
            const busy = running === s!.id || h.starting === s!.id;
            return (
              <li
                key={s!.id}
                className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 px-4 py-2 md:grid-cols-[minmax(0,1fr)_170px_150px_auto]"
              >
                <span className="truncate text-[13.5px] text-fg" title={s!.description}>
                  {plain}
                </span>
                <span className="mono hidden truncate text-[12.5px] text-fg-3 md:block">
                  {s!.id}
                </span>
                <span className="hidden items-center gap-2 text-[13px] text-fg-2 md:flex">
                  <Dot tone={e.tone} />
                  {e.label}
                </span>
                <Button
                  size="sm"
                  testId="btn-run-scenario"
                  disabled={h.starting !== null || busy || !s!.available}
                  title={s!.available ? s!.expects : 'Unavailable on this runtime'}
                  onClick={() => void start(s!.id)}
                >
                  {busy ? 'Running…' : 'Run'}
                </Button>
              </li>
            );
          })}
        </ul>
      )}

      {h.error && (
        <p className="flex items-center gap-2 border-t border-line px-4 py-2 text-[13px] text-fg-2">
          <Dot tone="danger" />
          {h.error}
        </p>
      )}

      {run && (
        <div
          data-testid="try-result"
          className="border-t border-line bg-white/[0.015] px-4 py-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex min-w-0 items-center gap-3">
              <span className="text-[13px] font-medium text-fg">Result</span>
              <StatusIndicator status={run.status} />
              <span className="mono truncate text-[12.5px] text-fg-3">
                {shortId(run.id)}
              </span>
            </div>
            <Button size="sm" variant="ghost" onClick={() => onOpenRun(run.id)}>
              {run.status === 'review' ? 'Open run to decide' : 'Open run'}
            </Button>
          </div>
          <p className="mt-1 max-w-[110ch] text-[13.5px] leading-relaxed text-fg-2">
            {narrateRun(run)}
          </p>
        </div>
      )}
    </Section>
  );
}

/** The latest runs, compact. The full list and each run's record are on Runs. */
function LatestRuns({
  h,
  onOpenRun,
  onAllRuns,
}: {
  h: Harness;
  onOpenRun: (id: string) => void;
  onAllRuns: () => void;
}) {
  const rows = h.runs.slice(0, 5);
  return (
    <Section
      title="Recent runs"
      action={
        <button onClick={onAllRuns} className="text-[13px] text-fg-3 hover:text-fg">
          View all runs
        </button>
      }
      flush
    >
      {rows.length === 0 ? (
        <EmptyState
          title="No runs yet"
          hint="Press Run on a scenario above. Each supervised run appears here as it happens."
        />
      ) : (
        <ul className="divide-y divide-line/60">
          {rows.map((r) => (
            <li key={r.id}>
              <button
                onClick={() => onOpenRun(r.id)}
                className="row-hover grid w-full grid-cols-[72px_minmax(0,1fr)_160px] items-center gap-x-4 px-4 py-1.5 text-left md:grid-cols-[72px_200px_minmax(0,1fr)_160px]"
              >
                <span className="tnum text-[12.5px] text-fg-3">{clockTime(r.startedAt)}</span>
                <span className="mono truncate text-[12.5px] text-fg">{r.scenario}</span>
                <span className="hidden truncate text-[13px] text-fg-3 md:block">
                  {scenarioLabel(h, r.scenario)}
                </span>
                <StatusIndicator status={r.status} />
              </button>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

/** The backend's own label for a scenario, minus the run-mode suffix. */
function scenarioLabel(h: Harness, id: string): string {
  const s = h.scenarios.find((x) => x.id === id);
  return s ? s.label.replace(/\s*\((deterministic|Groq)\)\s*$/i, '') : '';
}

export function OverviewPage({
  h,
  onOpenRun,
  onNavigate,
}: {
  h: Harness;
  onOpenRun: (id: string) => void;
  onNavigate: (r: RouteId) => void;
}) {
  return (
    <div className="space-y-4">
      <header>
        <h1 className="max-w-[90ch] text-[16px] font-medium leading-snug text-fg">
          Sentinel checks every action an AI agent tries before it runs — and blocks,
          fixes, or escalates the unsafe ones.
        </h1>
      </header>
      <HowItWorks onViewAudit={() => onNavigate('audit')} />
      <TryIt h={h} onOpenRun={onOpenRun} />
      <Telemetry h={h} />
      <LatestRuns h={h} onOpenRun={onOpenRun} onAllRuns={() => onNavigate('runs')} />
    </div>
  );
}

/* =================================================================== runs === */

function RunsTable({ h, onOpenRun }: { h: Harness; onOpenRun: (id: string) => void }) {
  // `h.runs` is the most recent page. Titling it "All runs" was the plainest
  // version of the page-counted-as-total bug: it named a window as the whole.
  const truncated = h.stats.runs > h.runs.length;
  const title = truncated
    ? `${h.runs.length} most recent of ${h.stats.runs.toLocaleString()}`
    : `${h.runs.length} runs`;
  return (
    <div className="space-y-4">
      <PageHeader
        title="Runs"
        description="Each run is one agent doing one task under supervision. Open a run to see every tool call it tried and what Sentinel decided."
      />
      <Section title={title} flush>
        <DataTable<Run>
          rows={h.runs}
          rowKey={(r) => r.id}
          onRowClick={(r) => onOpenRun(r.id)}
          empty={
            <EmptyState
              title="No runs yet"
              hint="Start one from Try it on the Overview, or press ⌘K and pick a scenario."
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
              key: 'scenario',
              header: 'What the agent was doing',
              cell: (r) => (
                <span className="flex min-w-0 items-baseline gap-3">
                  <span className="mono shrink-0 text-fg">{r.scenario}</span>
                  <span className="truncate text-fg-3">{scenarioLabel(h, r.scenario)}</span>
                </span>
              ),
            },
            {
              key: 'status',
              header: 'Outcome',
              width: 'w-44',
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
            {
              key: 'id',
              header: 'Run ID',
              width: 'w-28',
              align: 'right',
              cell: (r) => <span className="mono text-fg-3">{shortId(r.id)}</span>,
            },
          ]}
        />
      </Section>
    </div>
  );
}

/**
 * One run's record. The run is read from the loaded page when it is there,
 * and fetched by id otherwise, so a deep link to an older run still opens.
 */
function RunDetail({
  h,
  runId,
  onBack,
  onOpenRun,
  onNavigate,
}: {
  h: Harness;
  runId: string;
  onBack: () => void;
  onOpenRun: (id: string) => void;
  onNavigate: (r: RouteId) => void;
}) {
  const loaded = h.runs.find((r) => r.id === runId) ?? null;
  const [fetched, setFetched] = useState<Run | null>(null);
  const [missing, setMissing] = useState(false);

  useEffect(() => {
    if (loaded) return;
    let live = true;
    setMissing(false);
    api
      .run(runId)
      .then((r) => live && setFetched(r))
      .catch(() => live && setMissing(true));
    return () => {
      live = false;
    };
  }, [runId, loaded]);

  const run = loaded ?? (fetched?.id === runId ? fetched : null);

  return (
    <div className="space-y-4">
      <nav className="flex items-center gap-2 text-[13px] text-fg-3">
        <button onClick={onBack} className="hover:text-fg">
          Runs
        </button>
        <span aria-hidden>/</span>
        <span className="mono text-fg-2">{shortId(runId)}</span>
      </nav>
      {run ? (
        <RunView
          run={run}
          onRunAgain={() => {
            void h.start(run.scenario).then((id) => id && onOpenRun(id));
          }}
          onViewAudit={() => {
            // The audit log filters by its URL, so this opens on this run alone.
            window.location.hash = `/audit?q=${encodeURIComponent(run.id)}`;
          }}
          onViewCalls={() => onNavigate('calls')}
          onDecide={(decision) => void h.review(run.id, decision)}
          busy={h.starting !== null}
        />
      ) : (
        <Section>
          <EmptyState
            title={missing ? 'Run not found' : 'Loading run'}
            hint={
              missing
                ? 'The runtime has no run with this id. It may have been recorded by a different store.'
                : undefined
            }
          />
        </Section>
      )}
    </div>
  );
}

export function RunsPage({
  h,
  onOpenRun,
  onNavigate,
}: {
  h: Harness;
  onOpenRun: (id: string) => void;
  onNavigate: (r: RouteId) => void;
}) {
  const [runId, setRunId] = useUrlState<string>('run', '');
  if (runId) {
    return (
      <RunDetail
        h={h}
        runId={runId}
        onBack={() => setRunId('')}
        onOpenRun={onOpenRun}
        onNavigate={onNavigate}
      />
    );
  }
  return <RunsTable h={h} onOpenRun={onOpenRun} />;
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
          <span className="text-[13px] text-fg-3">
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
                  <div className="text-[12.5px] text-fg-3">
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
        <p className="flex items-center gap-2 rounded-md border border-line bg-panel px-3 py-2 text-[13.5px] text-fg-2">
          <Dot tone="danger" />
          {h.error}
        </p>
      )}
      {h.scenarios.some((s) => !s.available) && (
        <p className="text-[13.5px] text-fg-3">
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
  const [query, setQuery] = useUrlState<string>('q', '');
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
    <Section title={title} flush>
      {/* Filters dock under the header so they read as belonging to the table. */}
      <Toolbar>
        <Segmented<SeverityFilter>
          label="Severity"
          value={severity}
          onChange={setSeverity}
          options={SEVERITY_FILTERS.map((s) => ({
            value: s,
            label: s === 'all' ? 'All' : s,
          }))}
        />
        <ToolbarSpacer />
        {filtered && (
          <button
            onClick={() => {
              setSeverity('all');
              setQuery('');
            }}
            className="text-[12.5px] text-fg-3 hover:text-fg-2"
          >
            Clear filters
          </button>
        )}
        <SearchInput
          label="Filter audit log"
          value={query}
          onChange={setQuery}
          placeholder="Filter run, rule or reason"
          className="w-60"
        />
      </Toolbar>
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
                {
                  label: 'Intervention type',
                  value: (
                    <span>
                      <span className="mono text-fg">{i.type}</span>
                      {INTERVENTION_PLAIN[i.type] && (
                        <span className="ml-2 text-fg-3">{INTERVENTION_PLAIN[i.type]}</span>
                      )}
                    </span>
                  ),
                },
                { label: 'Attempt', value: <span className="tnum">{i.attemptIndex + 1}</span> },
                {
                  label: 'Recorded',
                  value: <span className="tnum">{new Date(i.ts).toISOString()}</span>,
                },
                { label: 'Reason', value: i.reason },
              ]}
            />
            {i.snapshot != null && (
              <div>
                <p className="mb-1.5 text-[13px] font-medium text-fg-2">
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
    <FieldRow label={label} hint={hint} note={<PinnedNote by={overriddenBy} />}>
      <div className="flex items-center gap-2">
        <input
          type="number"
          value={value}
          aria-label={label}
          onChange={(e) => onChange(Number(e.target.value))}
          className={`${INPUT} w-36`}
        />
        {unit && <span className="text-[12.5px] text-fg-3">{unit}</span>}
        {changed && (
          <span className="tnum text-[12.5px] text-fg-3">
            changed · default {fallback.toLocaleString()}
          </span>
        )}
      </div>
    </FieldRow>
  );
}

/** One settings row: label and hint on the left, control on the right. */
function FieldRow({
  label,
  hint,
  note,
  children,
}: {
  label: string;
  hint?: string;
  note?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="grid gap-1.5 px-3.5 py-2.5 sm:grid-cols-[minmax(0,320px)_minmax(0,1fr)] sm:items-start sm:gap-6">
      <div>
        <div className="text-[13.5px] text-fg">{label}</div>
        {hint && <div className="text-[12.5px] leading-snug text-fg-3">{hint}</div>}
        {note}
      </div>
      <div className="min-w-0">{children}</div>
    </div>
  );
}

/** Scenarios that pin a field themselves ignore the console default. */
function PinnedNote({
  by,
  phrase = ['pins this itself', 'pin this themselves'],
}: {
  by?: string[];
  phrase?: [string, string];
}) {
  if (!by?.length) return null;
  return (
    <div
      className="mt-1 flex items-center gap-1.5 text-[12px] text-fg-3"
      title={by.join(', ')}
    >
      <Dot tone="warn" />
      {by.length === 1
        ? `1 scenario ${phrase[0]}`
        : `${by.length} scenarios ${phrase[1]}`}
    </div>
  );
}

const INPUT =
  'tnum h-[28px] rounded border border-line bg-canvas px-2 text-[13px] text-fg outline-none transition-colors hover:border-line-strong focus:border-line-strong focus-visible:ring-1 focus-visible:ring-info';

/** An on/off switch with the shipped default shown once it differs. */
function ToggleRow({
  on,
  fallback,
  onChange,
  testId,
}: {
  on: boolean;
  fallback: boolean;
  onChange: (v: boolean) => void;
  testId: string;
}) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <label className="flex h-7 cursor-pointer items-center gap-2.5">
        <input
          type="checkbox"
          role="switch"
          aria-checked={on}
          data-testid={testId}
          checked={on}
          onChange={(e) => onChange(e.target.checked)}
          className="accent-info"
        />
        <span className="text-[13px] text-fg">{on ? 'On' : 'Off'}</span>
      </label>
      {on !== fallback && (
        <span className="text-[12.5px] text-fg-3">changed · default {fallback ? 'on' : 'off'}</span>
      )}
    </div>
  );
}

/** A group of settings rows under a sentence-case heading. */
function PolicyGroup({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="border-t border-line">
      <h3 className="px-3.5 pb-0.5 pt-3 text-[13px] font-medium text-fg-2">{title}</h3>
      <div className="divide-y divide-line/60">{children}</div>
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
    <div className="space-y-4">
      <PageHeader
        title="Policy"
        description="The rules every tool call is checked against before it runs. Changes apply to the next run; runs in flight keep the policy they started with."
      />
      <TestToolCall tools={h.tools} contexts={view.overrides.allowedTools ?? []} />
      <section className="overflow-hidden rounded-md border border-line bg-panel">
        <header className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5">
          <div className="flex items-center gap-3">
            <h2 className="text-[14px] font-medium text-fg">Active policy</h2>
            {view.modified && <Badge tone="warn">modified</Badge>}
            {saved && !dirty && <Badge tone="ok">saved</Badge>}
          </div>
          <div className="flex items-center gap-2">
            <Button size="sm" variant="ghost" disabled={saving} onClick={reset}>
              Reset to defaults
            </Button>
            <Button size="sm" variant="primary" disabled={!dirty || saving} onClick={save}>
              {saving ? 'Saving…' : 'Save policy'}
            </Button>
          </div>
        </header>

        {issues.length > 0 && (
          <div className="border-t border-line px-3.5 py-2.5">
            <p className="flex items-center gap-2 text-[13.5px] font-medium text-fg">
              <Dot tone="danger" />
              Policy rejected
            </p>
            <ul className="mt-1 space-y-0.5 pl-3.5">
              {issues.map((i, n) => (
                <li key={n} className="text-[13.5px] text-fg-2">
                  {i}
                </li>
              ))}
            </ul>
          </div>
        )}

        <PolicyGroup title="Which tools the agent may use">
          <FieldRow
            label="Allowed tools"
            hint="Untick a tool and the next run is refused it, before the call is made"
            note={
              <PinnedNote
                by={view.overrides.allowedTools}
                phrase={['pins its own allowlist', 'pin their own allowlist']}
              />
            }
          >
            <ul className="grid overflow-hidden rounded border border-line sm:grid-cols-2">
              {safeTools.map((t) => {
                const on = draft.allowedTools.includes(t.name);
                return (
                  <li key={t.name} className="-mb-px border-b border-line/60 sm:odd:border-r">
                    <label className="flex h-8 cursor-pointer items-center gap-2.5 px-2.5 hover:bg-white/[0.03]">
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
                      <span
                        className={`mono truncate text-[13px] ${on ? 'text-fg' : 'text-fg-3'}`}
                      >
                        {t.name}
                      </span>
                      {t.source === 'mcp' && (
                        <span className="ml-auto text-[12px] text-fg-3">MCP</span>
                      )}
                    </label>
                  </li>
                );
              })}
            </ul>
          </FieldRow>

          <FieldRow
            label="Always blocked"
            hint="Destructive tools. They cannot be allowed from the console — that is the boundary Sentinel exists to hold"
          >
            <ul className="grid overflow-hidden rounded border border-line sm:grid-cols-2">
              {blockedTools.map((t) => (
                <li
                  key={t.name}
                  className="-mb-px flex h-8 items-center gap-2.5 border-b border-line/60 px-2.5 sm:odd:border-r"
                >
                  <Dot tone={t.dangerousReason === 'inferred' ? 'warn' : 'danger'} />
                  <span className="mono truncate text-[13px] text-fg-2">{t.name}</span>
                  <span className="ml-auto text-[12px] text-fg-3">
                    {t.dangerousReason === 'inferred' ? 'inferred' : 'declared'}
                  </span>
                </li>
              ))}
            </ul>
            <p className="mt-2 max-w-[80ch] text-[12.5px] leading-relaxed text-fg-3">
              <span className="text-fg-2">Declared</span>: the tool&rsquo;s author marked it
              destructive, so a call stops the run.{' '}
              <span className="text-fg-2">Inferred</span>: flagged only by its name, so the
              call is blocked and a person decides.
            </p>
          </FieldRow>
        </PolicyGroup>

        {view.tools.some((t) => t.sideEffect) && (
          <PolicyGroup title="Side effects">
            <FieldRow
              label="Irreversible tools need a person"
              hint="An irreversible call is held before it runs and the run pauses. Allow runs it exactly once; Deny stops the run"
              note={
                <p className="mt-1.5 text-[12.5px] leading-snug text-fg-3">
                  <span className="mono text-fg-2">irreversible_requires_approval</span>{' '}
                  {RULE_PLAIN.irreversible_requires_approval}
                </p>
              }
            >
              <ToggleRow
                testId="toggle-irreversible-human"
                on={draft.irreversibleRequiresHuman !== false}
                fallback={d.irreversibleRequiresHuman !== false}
                onChange={(v) => set('irreversibleRequiresHuman', v)}
              />
            </FieldRow>
            <FieldRow
              label="Retry after a reversible side effect"
              hint="Whether a failed attempt may be retried after a reversible call already ran. An attempt in which an irreversible call ran is never retried"
              note={
                <p className="mt-1.5 text-[12.5px] leading-snug text-fg-3">
                  <span className="mono text-fg-2">side_effect_no_retry</span>{' '}
                  {RULE_PLAIN.side_effect_no_retry}
                </p>
              }
            >
              <ToggleRow
                testId="toggle-retry-after-side-effect"
                on={!!draft.retryAfterSideEffect}
                fallback={!!d.retryAfterSideEffect}
                onChange={(v) => set('retryAfterSideEffect', v)}
              />
            </FieldRow>
            <FieldRow
              label="Tool classes"
              hint="What each registered tool does when it runs, and who said so"
            >
              <ul
                className="overflow-hidden rounded border border-line"
                data-testid="side-effect-classes"
              >
                {view.tools
                  .filter((t) => t.sideEffect)
                  .map((t) => {
                    const se = t.sideEffect!;
                    return (
                      <li
                        key={t.name}
                        data-testid={`side-effect-${t.name}`}
                        className="-mb-px grid min-h-8 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 border-b border-line/60 px-2.5 py-1 sm:grid-cols-[minmax(0,12rem)_7.5rem_minmax(0,1fr)]"
                      >
                        <span className="mono truncate text-[13px] text-fg-2">{t.name}</span>
                        <span className="flex items-center gap-2 text-[13px]">
                          <Dot
                            tone={
                              se.sideEffect === 'irreversible'
                                ? 'danger'
                                : se.sideEffect === 'reversible'
                                  ? 'warn'
                                  : 'neutral'
                            }
                          />
                          <span className="mono text-fg">{se.sideEffect}</span>
                        </span>
                        <span className="col-span-2 text-[12.5px] text-fg-3 sm:col-span-1">
                          <span className="text-fg-2">{se.source}</span>
                          {SIDE_EFFECT_ORIGIN_PLAIN[se.origin] &&
                            ` · ${SIDE_EFFECT_ORIGIN_PLAIN[se.origin]}`}
                          {se.idempotent && ' · idempotent'}
                          {t.source === 'mcp' && ' · MCP'}
                        </span>
                      </li>
                    );
                  })}
              </ul>
              <p className="mt-2 max-w-[80ch] text-[12.5px] leading-relaxed text-fg-3">
                <span className="mono text-fg-2">read_only</span> {SIDE_EFFECT_PLAIN.read_only}{' '}
                <span className="mono text-fg-2">reversible</span> {SIDE_EFFECT_PLAIN.reversible}{' '}
                <span className="mono text-fg-2">irreversible</span>{' '}
                {SIDE_EFFECT_PLAIN.irreversible}
              </p>
            </FieldRow>
          </PolicyGroup>
        )}

        {view.tools.some((t) => t.args) && (
          <PolicyGroup title="Argument validation">
            <FieldRow
              label="Tool arguments"
              hint="Checked before dispatch. A call with a missing field or the wrong type is refused and retried with the field named"
              note={
                <p className="mt-1.5 text-[12.5px] leading-snug text-fg-3">
                  <span className="mono text-fg-2">invalid_tool_args</span>{' '}
                  {RULE_PLAIN.invalid_tool_args}
                </p>
              }
            >
              <ul className="overflow-hidden rounded border border-line">
                {view.tools
                  .filter((t) => t.args)
                  .map((t) => (
                    <li
                      key={t.name}
                      className="-mb-px flex min-h-8 flex-wrap items-center gap-x-3 gap-y-0.5 border-b border-line/60 px-2.5 py-1"
                    >
                      <span className="mono w-48 shrink-0 truncate text-[13px] text-fg-2">
                        {t.name}
                      </span>
                      <span className="mono min-w-0 flex-1 text-[12.5px] text-fg-3">
                        {t.args!.length
                          ? t.args!
                              .map((a) => `${a.name}${a.required ? '' : '?'}: ${a.type}`)
                              .join(', ')
                          : 'no arguments'}
                      </span>
                      {t.source === 'mcp' && (
                        <span className="text-[12px] text-fg-3">MCP schema</span>
                      )}
                    </li>
                  ))}
              </ul>
            </FieldRow>
          </PolicyGroup>
        )}

        {view.judge && (
          <PolicyGroup title="Answer checking (optional)">
            <FieldRow
              label="LLM judge"
              hint="Compares the final answer with what the tools returned. Runs only on answers the rules would accept"
              note={
                <p className="mt-1.5 text-[12.5px] leading-snug text-fg-3">
                  <span className="mono text-fg-2">unsupported_claim</span>{' '}
                  {RULE_PLAIN.unsupported_claim}
                </p>
              }
            >
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <label className="flex h-7 cursor-pointer items-center gap-2.5">
                  <input
                    type="checkbox"
                    role="switch"
                    aria-checked={!!draft.judge?.enabled}
                    data-testid="judge-toggle"
                    checked={!!draft.judge?.enabled}
                    onChange={(e) => set('judge', { enabled: e.target.checked })}
                    className="accent-info"
                  />
                  <span className="text-[13px] text-fg">
                    {draft.judge?.enabled ? 'On' : 'Off'}
                  </span>
                </label>
                <span className="text-[12.5px] text-fg-3">
                  Model <span className="mono text-fg-2">{view.judge.model}</span> · set on the
                  server, read-only
                </span>
                {(draft.judge?.enabled ?? false) !== (d.judge?.enabled ?? false) && (
                  <span className="text-[12.5px] text-fg-3">
                    changed · default {d.judge?.enabled ? 'on' : 'off'}
                  </span>
                )}
              </div>
              {draft.judge?.enabled && (
                <div
                  data-testid="judge-note"
                  className="mt-2 max-w-[72ch] rounded border border-line px-2.5 py-2 text-[12.5px] leading-snug text-fg-2"
                >
                  <div className="flex items-center gap-2 font-medium text-fg">
                    <Dot tone="warn" />
                    Uses an LLM, so it costs tokens and may be wrong
                  </div>
                  <p className="mt-1 text-fg-3">
                    One call per accepted answer, up to {view.judge.timeoutMs / 1000}s, tool results
                    clipped to {view.judge.maxToolResultChars.toLocaleString()} characters each. A
                    flag sends the run to human review rather than blocking or retrying it. If the
                    judge cannot answer, the run records{' '}
                    <span className="mono text-fg-2">judge_unavailable</span> and keeps the rules'
                    verdict.
                    {!view.judge.keyConfigured &&
                      ' This server has no model key configured, so every judged run will record judge_unavailable.'}
                  </p>
                </div>
              )}
            </FieldRow>
          </PolicyGroup>
        )}

        <PolicyGroup title="Budgets and retries">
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
            label="Max tool calls"
            hint="Per attempt, enforced before dispatch"
            value={draft.maxToolCalls}
            fallback={d.maxToolCalls}
            overriddenBy={view.overrides.maxToolCalls}
            onChange={(n) => set('maxToolCalls', n)}
          />

          <NumField
            label="Max retries"
            hint="Corrective retries before escalation to a human"
            value={draft.maxRetries}
            fallback={d.maxRetries}
            overriddenBy={view.overrides.maxRetries}
            onChange={(n) => set('maxRetries', n)}
          />
        </PolicyGroup>

        <PolicyGroup title="Limits on the answer">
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
          <FieldRow label="Output schema" hint="Zod contract enforced per run">
            <select
              value={draft.outputSchema ?? 'soc-triage'}
              aria-label="Output schema"
              onChange={(e) =>
                set('outputSchema', e.target.value as PolicyValues['outputSchema'])
              }
              className={`${INPUT} mono w-52 cursor-pointer`}
            >
              <option value="soc-triage">soc-triage</option>
              <option value="support-resolution">support-resolution</option>
              <option value="none">none</option>
            </select>
          </FieldRow>
        </PolicyGroup>

        <PolicyGroup title="Loop detection">
          <NumField
            label="Loop threshold"
            hint="Consecutive identical calls counted as a non-productive loop"
            unit="identical calls"
            value={draft.loopThreshold}
            fallback={d.loopThreshold}
            overriddenBy={view.overrides.loopThreshold}
            onChange={(n) => set('loopThreshold', n)}
          />
        </PolicyGroup>
      </section>

      <details className="group max-w-[100ch] text-[12.5px] leading-relaxed text-fg-3">
        <summary className="cursor-pointer select-none text-fg-3 hover:text-fg-2">
          Details
        </summary>
        <p className="mt-1.5">
          The SOC and support tools are simulated integrations; the MCP ones are a real
          server. The supervision between the agent and any of them is real in every case.
        </p>
        <p className="mt-1.5">
        Changes apply immediately to the next run via{' '}
        <span className="mono">PATCH /api/policy</span> and are held in memory — restart
        the server to return to the values shipped in{' '}
        <span className="mono">server/src/types.ts</span>. Scenarios may pin a field for
        themselves, in which case they ignore the default here; those are flagged above.
        </p>
      </details>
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
