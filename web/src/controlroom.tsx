import { useMemo } from 'react';
import {
  Dot,
  EmptyState,
  StatusIndicator,
  type Tone,
  clockTime,
  shortId,
} from './components/ui';
import { CountUp } from './components/reactbits/CountUp';
import { bucketRuns, deriveIncidents, flattenToolCalls } from './derive';
import type { Harness } from './useHarness';
import type { HarnessEvent, Run } from './types';

/**
 * The control room.
 *
 * Composition is deliberately not a stack of cards. The screen is organised
 * around one question — what is the harness doing to the agent right now — so
 * the execution graph is the centrepiece, telemetry is a thin strip rather than
 * four tiles, and the event stream is a terminal rather than a feed of panels.
 *
 * Every value is real: the nodes read the current run's attempts and findings,
 * the stream is the live SSE feed, the sparklines bucket actual timestamps.
 */

/* ------------------------------------------------------------------ header --- */

function CommandHeader({ h }: { h: Harness }) {
  const running = h.runs.some((r) => r.status === 'running');
  return (
    <header className="flex flex-wrap items-center gap-x-4 gap-y-1.5 border-b border-line px-1 pb-3">
      <div className="flex items-baseline gap-2.5">
        <h1 className="text-[13px] font-semibold uppercase tracking-[0.1em] text-fg">
          Live supervision
        </h1>
        <span className="flex items-center gap-1.5 text-[11px] text-fg-3">
          <Dot tone={running ? 'info' : 'ok'} live={running} />
          {running ? 'run in flight' : 'idle'}
        </span>
      </div>
      <p className="text-[12px] text-fg-3">
        Autonomous agents are running. Sentinel controls what they can do.
      </p>
    </header>
  );
}

/* --------------------------------------------------------- execution graph --- */

type NodeState = 'idle' | 'active' | 'pass' | 'warn' | 'fail';

interface GraphNode {
  id: string;
  label: string;
  detail: string;
  state: NodeState;
}

const NODE_TEXT: Record<NodeState, string> = {
  idle: 'text-fg-3',
  active: 'text-info',
  pass: 'text-ok',
  warn: 'text-warn',
  fail: 'text-danger',
};

const NODE_DOT: Record<NodeState, string> = {
  idle: 'bg-fg-3',
  active: 'bg-info',
  pass: 'bg-ok',
  warn: 'bg-warn',
  fail: 'bg-danger',
};

const DECISION_WORD: Record<Run['status'], string> = {
  healed: 'REPAIR',
  killed: 'STOP',
  escalated: 'ESCALATE',
  review: 'ASK HUMAN',
  cleared: 'CLEARED',
  healthy: 'ALLOW',
  isolated: 'ISOLATE',
  running: 'deciding',
};

/**
 * The pipeline with each stage reading its own state off the run.
 *
 * This replaces a row of decorative chips. Watching a run, you can see which
 * stage refused the call and why without opening a table first.
 */
function buildGraph(run: Run | null): GraphNode[] {
  if (!run) {
    return [
      { id: 'agent', label: 'Agent', detail: 'no run', state: 'idle' },
      { id: 'sandbox', label: 'Sandbox', detail: 'armed', state: 'idle' },
      { id: 'tool', label: 'Tool call', detail: 'none', state: 'idle' },
      { id: 'detector', label: 'Detector', detail: '11 rules', state: 'idle' },
      { id: 'policy', label: 'Policy', detail: 'loaded', state: 'idle' },
      { id: 'controller', label: 'Controller', detail: 'waiting', state: 'idle' },
      { id: 'audit', label: 'Audit', detail: 'sqlite', state: 'idle' },
    ];
  }

  const calls = run.attempts.flatMap((a) => a.toolCalls);
  const blocked = calls.filter((c) => c.blocked);
  const findings = run.attempts.flatMap((a) => a.findings);
  const last = calls[calls.length - 1];
  const live = run.status === 'running';
  const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;

  return [
    {
      id: 'agent',
      label: 'Agent',
      detail: live ? 'running' : plural(run.attempts.length, 'attempt'),
      state: live ? 'active' : 'pass',
    },
    {
      id: 'sandbox',
      label: 'Sandbox',
      detail: `${plural(calls.length, 'call')}, ${blocked.length} refused`,
      state: blocked.length ? 'fail' : 'pass',
    },
    {
      id: 'tool',
      label: 'Tool call',
      detail: last?.name ?? 'none',
      state: last?.blocked ? 'fail' : last ? 'pass' : 'idle',
    },
    {
      id: 'detector',
      label: 'Detector',
      detail: findings.length ? plural(findings.length, 'finding') : 'clean',
      state: findings.length ? 'warn' : 'pass',
    },
    {
      id: 'policy',
      label: 'Policy',
      detail: blocked[0]?.blockedKind?.replace(/_/g, ' ') ?? 'within limits',
      state: blocked.length ? 'fail' : 'pass',
    },
    {
      id: 'controller',
      label: 'Controller',
      detail: DECISION_WORD[run.status],
      state:
        run.status === 'killed' || run.status === 'escalated'
          ? 'fail'
          : run.status === 'review'
            ? 'warn'
            : 'pass',
    },
    {
      id: 'audit',
      label: 'Audit',
      detail: plural(run.interventions.length, 'record'),
      state: run.interventions.length ? 'pass' : 'idle',
    },
  ];
}

function ExecutionGraph({ run }: { run: Run | null }) {
  const nodes = buildGraph(run);
  // Only the leg feeding the currently-acting node animates. A pipeline that
  // pulses everywhere states nothing about where execution actually is.
  const activeIndex = nodes.findIndex((n) => n.state === 'active');

  return (
    <section className="surface p-3.5">
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-[11px] font-medium uppercase tracking-[0.09em] text-fg-3">
          Execution path
        </h2>
        {run && (
          <span className="mono text-[11px] text-fg-3">
            {shortId(run.id)} · {run.scenario}
          </span>
        )}
      </div>

      <ol className="flex items-stretch overflow-x-auto pb-1">
        {nodes.map((n, i) => (
          <li key={n.id} className="flex shrink-0 items-center">
            {i > 0 && (
              <span
                aria-hidden
                className={`mx-1.5 h-px w-5 shrink-0 ${
                  i === activeIndex ? 'beam bg-info/40' : 'bg-line-strong'
                }`}
              />
            )}
            <div className="min-w-[110px] rounded-sm border border-line bg-raised px-2.5 py-1.5">
              <div className="flex items-center gap-1.5">
                <span aria-hidden className={`h-1 w-1 rounded-full ${NODE_DOT[n.state]}`} />
                <span className="text-[11px] font-medium text-fg">{n.label}</span>
              </div>
              <p
                className={`mono mt-0.5 truncate text-[10.5px] ${NODE_TEXT[n.state]}`}
                title={n.detail}
              >
                {n.detail}
              </p>
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}

/* ---------------------------------------------------------------- telemetry --- */

function Spark({ values, tone }: { values: number[]; tone: string }) {
  const max = Math.max(1, ...values);
  const points = values
    .map((v, i) => {
      const x = (i / Math.max(1, values.length - 1)) * 100;
      const y = 16 - (v / max) * 14;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');
  return (
    <svg
      viewBox="0 0 100 16"
      preserveAspectRatio="none"
      className={`mt-1 h-4 w-full ${tone}`}
      aria-hidden
    >
      <polyline
        points={points}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.25"
        vectorEffect="non-scaling-stroke"
        opacity="0.75"
      />
    </svg>
  );
}

function Telemetry({ h }: { h: Harness }) {
  const buckets = useMemo(() => bucketRuns(h.runs, '24h', 24), [h.runs]);
  const dayAgo = Date.now() - 86_400_000;
  const today = h.runs.filter((r) => r.startedAt >= dayAgo);

  const items = [
    {
      label: 'Runs',
      value: h.stats.runs,
      delta: today.length,
      series: buckets.map((b) => b.runs),
      tone: 'text-fg',
    },
    {
      label: 'Review',
      value: h.stats.review,
      delta: today.filter((r) => r.status === 'review').length,
      series: buckets.map((b) => b.incidents),
      tone: 'text-warn',
    },
    {
      label: 'Healed',
      value: h.stats.healed,
      delta: today.filter((r) => r.status === 'healed').length,
      series: buckets.map((b) => Math.max(0, b.runs - b.incidents)),
      tone: 'text-ok',
    },
    {
      label: 'Stopped',
      value: h.stats.stopped,
      delta: today.filter((r) => r.status === 'killed' || r.status === 'escalated').length,
      series: buckets.map((b) => b.incidents),
      tone: 'text-danger',
    },
  ];

  return (
    <div className="grid grid-cols-2 gap-px overflow-hidden rounded-md border border-line bg-line lg:grid-cols-4">
      {items.map((m) => (
        <div key={m.label} className="bg-panel px-3 py-2">
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-[10.5px] font-medium uppercase tracking-[0.07em] text-fg-3">
              {m.label}
            </span>
            <span className="mono tnum text-[10.5px] text-fg-3">+{m.delta} today</span>
          </div>
          <CountUp
            to={m.value}
            className={`mono tnum block text-[21px] font-semibold leading-tight ${m.tone}`}
          />
          <Spark values={m.series} tone={m.tone} />
        </div>
      ))}
    </div>
  );
}

/* -------------------------------------------------------------- event stream --- */

const EVENT_LABEL: Record<HarnessEvent['type'], string> = {
  'run:started': 'RUN_START',
  'run:updated': 'RUN_UPDATE',
  'run:finished': 'RUN_END',
  'attempt:started': 'ATTEMPT_START',
  'attempt:finished': 'ATTEMPT_END',
  'tool:called': 'TOOL_CALL',
  finding: 'FINDING',
  intervention: 'DECISION',
};

function verdictOf(e: HarnessEvent): { text: string; tone: string } | null {
  const p = e.payload as Record<string, unknown> | undefined;
  if (e.type === 'tool:called') {
    return p?.blocked
      ? { text: 'BLOCK', tone: 'text-danger' }
      : { text: 'ALLOW', tone: 'text-ok' };
  }
  if (e.type === 'finding') return { text: 'FAIL', tone: 'text-warn' };
  if (e.type === 'intervention') {
    const t = String(p?.type ?? '');
    if (t === 'kill' || t === 'escalate') {
      return { text: t.toUpperCase(), tone: 'text-danger' };
    }
    if (t === 'review') return { text: 'REVIEW', tone: 'text-warn' };
    return { text: t.toUpperCase() || 'OK', tone: 'text-ok' };
  }
  return null;
}

function subjectOf(e: HarnessEvent): string {
  const p = e.payload as Record<string, unknown> | undefined;
  return String(p?.name ?? p?.rule ?? p?.scenario ?? shortId(e.runId));
}

/**
 * Live stream, backfilled.
 *
 * The SSE feed starts empty on every page load, which left a 340px panel
 * reading "no events yet" on a runtime holding thousands of recorded
 * decisions. The backlog is drawn from the audit trail — the same events,
 * already persisted — so the stream opens populated and live events push in
 * on top of it.
 */
function EventStream({
  feed,
  audit,
}: {
  feed: HarnessEvent[];
  audit: Harness['audit'];
}) {
  const rows = useMemo(() => {
    const live = feed.map((e) => ({
      key: `l:${e.ts}:${e.runId}:${e.type}`,
      ts: e.ts,
      kind: e.type.replace(':', '_').toUpperCase(),
      subject: subjectOf(e),
      verdict: verdictOf(e),
    }));
    const backlog = audit.slice(0, 60).map((i) => ({
      key: `a:${i.id}`,
      ts: i.ts,
      kind: 'INTERVENTION',
      subject: i.reason.split('—')[0]!.trim().slice(0, 46),
      verdict:
        i.type === 'kill' || i.type === 'escalate'
          ? { text: i.type.toUpperCase(), tone: 'text-danger' }
          : i.type === 'review'
            ? { text: 'REVIEW', tone: 'text-warn' }
            : { text: i.type.toUpperCase(), tone: 'text-ok' },
    }));
    return [...live, ...backlog].sort((a, b) => b.ts - a.ts).slice(0, 120);
  }, [feed, audit]);

  return EventStreamView({ rows, liveCount: feed.length });
}

function EventStreamView({
  rows,
  liveCount,
}: {
  rows: {
    key: string;
    ts: number;
    kind: string;
    subject: string;
    verdict: { text: string; tone: string } | null;
  }[];
  liveCount: number;
}) {
  return (
    <section className="surface flex flex-col">
      <header className="flex items-center justify-between border-b border-line px-3.5 py-2">
        <h2 className="text-[11px] font-medium uppercase tracking-[0.09em] text-fg-3">
          Live event stream
        </h2>
        <span className="mono tnum text-[10.5px] text-fg-3">
          {liveCount > 0 ? `${liveCount} live · ` : ''}
          {rows.length}
        </span>
      </header>
      <div className="max-h-[420px] flex-1 overflow-y-auto">
        {rows.length === 0 ? (
          <div className="p-4">
            <EmptyState
              title="Nothing recorded yet"
              hint="Start a supervised run — press ⌘1 — and every decision appears here as it happens."
            />
          </div>
        ) : (
          <ul className="divide-y divide-line/50">
            {rows.map((r) => (
              <li
                key={r.key}
                className="row-hover flex items-center gap-3 px-3.5 py-[5px]"
              >
                <span className="mono tnum shrink-0 text-[11px] text-fg-3">
                  {clockTime(r.ts)}
                </span>
                <span className="mono w-[104px] shrink-0 truncate text-[11px] text-fg-2">
                  {r.kind}
                </span>
                <span className="mono min-w-0 flex-1 truncate text-[11px] text-fg">
                  {r.subject}
                </span>
                {r.verdict && (
                  <span
                    className={`mono shrink-0 text-[10.5px] font-medium ${r.verdict.tone}`}
                  >
                    {r.verdict.text}
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

/* ---------------------------------------------------- recent runs + health --- */

function RecentRuns({ h, onOpen }: { h: Harness; onOpen: () => void }) {
  const rows = h.runs.slice(0, 6);
  return (
    <section className="surface flex flex-col">
      <header className="flex items-center justify-between border-b border-line px-3.5 py-2">
        <h2 className="text-[11px] font-medium uppercase tracking-[0.09em] text-fg-3">
          Recent runs
        </h2>
        <button onClick={onOpen} className="text-[11px] text-info hover:underline">
          all
        </button>
      </header>
      <ul className="divide-y divide-line/50">
        {rows.map((r) => (
          <li key={r.id}>
            <button
              onClick={() => h.selectRun(r.id)}
              className={`row-hover flex w-full items-center gap-2.5 px-3.5 py-2 text-left ${
                h.currentRun?.id === r.id ? 'bg-white/[0.04]' : ''
              }`}
            >
              <span className="mono shrink-0 text-[11px] text-fg-3">{shortId(r.id)}</span>
              <span className="mono min-w-0 flex-1 truncate text-[11px] text-fg">
                {r.scenario}
              </span>
              <span className="shrink-0">
                <StatusIndicator status={r.status} withLabel={false} />
              </span>
            </button>
          </li>
        ))}
        {!rows.length && (
          <li className="p-4">
            <EmptyState title="No runs yet" hint="Press ⌘1 to start one." />
          </li>
        )}
      </ul>
    </section>
  );
}

function SystemHealth({ h }: { h: Harness }) {
  const calls = useMemo(() => flattenToolCalls(h.runs), [h.runs]);
  const open = useMemo(
    () => deriveIncidents(h.runs).filter((i) => i.status === 'open').length,
    [h.runs],
  );

  const rows: { label: string; tone: Tone; value: string }[] = [
    {
      label: 'Runtime',
      tone: h.connected ? 'ok' : 'danger',
      value: h.connected ? 'connected' : 'unreachable',
    },
    {
      label: 'MCP',
      tone: h.health?.mcp ? 'ok' : 'neutral',
      value: h.health?.mcp?.server ?? 'none',
    },
    { label: 'Audit store', tone: 'ok', value: h.health?.auditStore ?? 'unknown' },
    {
      label: 'Model',
      tone: h.health?.llm ? 'ok' : 'neutral',
      value: h.health?.llm?.model ?? 'not configured',
    },
    { label: 'Tool calls', tone: 'neutral', value: `${calls.length} observed` },
    { label: 'Open reviews', tone: open ? 'warn' : 'ok', value: String(open) },
  ];

  return (
    <section className="surface flex flex-col">
      <header className="border-b border-line px-3.5 py-2">
        <h2 className="text-[11px] font-medium uppercase tracking-[0.09em] text-fg-3">
          System health
        </h2>
      </header>
      <ul className="divide-y divide-line/50">
        {rows.map((r) => (
          <li key={r.label} className="flex items-center gap-2.5 px-3.5 py-2">
            <Dot tone={r.tone} />
            <span className="flex-1 text-[11.5px] text-fg-2">{r.label}</span>
            <span className="mono truncate text-[11px] text-fg-3" title={r.value}>
              {r.value}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/* --------------------------------------------------------------------- page --- */

export function ControlRoom({ h, onAllRuns }: { h: Harness; onAllRuns: () => void }) {
  return (
    <div className="space-y-3">
      <CommandHeader h={h} />
      <ExecutionGraph run={h.currentRun} />
      <Telemetry h={h} />
      <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,320px)]">
        <EventStream feed={h.feed} audit={h.audit} />
        <div className="grid gap-3 content-start">
          <RecentRuns h={h} onOpen={onAllRuns} />
          <SystemHealth h={h} />
        </div>
      </div>
    </div>
  );
}
