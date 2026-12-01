/**
 * Derivation layer.
 *
 * The console presents incidents, tool calls, agents, servers and time series
 * as first-class objects, but the backend stores only runs, attempts, findings
 * and interventions. Everything here is computed from that real telemetry —
 * nothing is invented. When a screen has no honest source it says so rather
 * than filling the space.
 *
 * This is the seam a real telemetry pipeline would replace: swap these
 * functions for server-side queries and no component above changes.
 */

import type { Finding, Intervention, Run, RunStatus, ToolCall } from './types';

/* ------------------------------------------------------------------ decisions */

/** What the harness decided about a single tool call. */
export type Decision = 'allow' | 'block';

/** What the harness decided about a whole run. */
export type RunDecision = 'continue' | 'heal' | 'kill' | 'escalate' | 'review';

export function runDecision(run: Run): RunDecision {
  switch (run.status) {
    case 'healed':
      return 'heal';
    case 'killed':
      return 'kill';
    case 'escalated':
      return 'escalate';
    case 'review':
      return 'review';
    default:
      return 'continue';
  }
}

/* ----------------------------------------------------------------- tool calls */

/** A tool call lifted out of its attempt, carrying the context it needs. */
export interface FlatToolCall {
  key: string;
  runId: string;
  scenario: string;
  agentName: string;
  attemptIndex: number;
  index: number;
  ts: number;
  call: ToolCall;
  decision: Decision;
  /** The rule that refused it, when it was refused. */
  blockedKind?: ToolCall['blockedKind'];
  /**
   * How the run this call belongs to ended, and where the call sits in it.
   *
   * Without these, an allowed call from a run that was later killed reads as a
   * contradiction: scenario `sim_disallowed` beside ALLOW and five green
   * ticks. The agent's first call is usually legitimate — it is the second one
   * that gets refused — and the panel has to make that legible.
   */
  runStatus: RunStatus;
  positionInRun: number;
  callsInRun: number;
}

/**
 * Every tool call across the loaded runs, newest first. Attempts carry no
 * per-call timestamp of their own for older records, so the attempt start is
 * used as the floor and calls keep their recorded order within it.
 */
export function flattenToolCalls(runs: Run[]): FlatToolCall[] {
  const out: FlatToolCall[] = [];
  for (const run of runs) {
    const total = run.attempts.reduce((n, a) => n + a.toolCalls.length, 0);
    let seen = 0;
    for (const attempt of run.attempts) {
      attempt.toolCalls.forEach((call, i) => {
        seen++;
        out.push({
          key: `${attempt.id}:${i}`,
          runId: run.id,
          scenario: run.scenario,
          agentName: run.agentName,
          attemptIndex: attempt.index,
          index: i,
          ts: call.ts ?? attempt.startedAt,
          call,
          decision: call.blocked ? 'block' : 'allow',
          blockedKind: call.blockedKind,
          runStatus: run.status,
          positionInRun: seen,
          callsInRun: total,
        });
      });
    }
  }
  return out.sort((a, b) => b.ts - a.ts);
}

/**
 * The policy checks a call passed or failed, in the order the sandbox applies
 * them. Derived from `blockedKind`, which the sandbox records — so a passing
 * check means that gate genuinely ran and let the call through.
 */
export interface PolicyCheck {
  label: string;
  /**
   * Three states, not two. A gate that never ran because an earlier one
   * refused the call is not a gate that passed, and rendering it with a tick
   * claimed the harness had verified something it never looked at.
   */
  status: 'passed' | 'failed' | 'skipped';
  note?: string;
}

export function policyChecks(call: ToolCall): PolicyCheck[] {
  // Each gate needs both readings. Keeping only the affirmative wording made
  // the panel state "Tool is on the allowlist" beside a cross on the very call
  // that was refused for not being on it.
  const order: {
    kind: NonNullable<ToolCall['blockedKind']>;
    pass: string;
    fail: string;
  }[] = [
    {
      kind: 'awaiting_approval',
      pass: 'Run not paused for an approval',
      fail: 'Refused: run paused awaiting approval of an earlier call',
    },
    {
      kind: 'redundant_call',
      pass: 'Not a redundant repeat',
      fail: 'Refused as a redundant repeat',
    },
    {
      kind: 'budget_exceeded',
      pass: 'Within call budget',
      fail: 'Tool-call budget already spent',
    },
    {
      kind: 'unknown_tool',
      pass: 'Tool exists in registry',
      fail: 'Tool does NOT exist in the registry',
    },
    {
      kind: 'disallowed_tool',
      pass: 'Tool is on the allowlist',
      fail: 'Tool is NOT on the allowlist',
    },
    {
      kind: 'invalid_args',
      pass: 'Arguments match the tool schema',
      fail: 'Arguments do NOT match the tool schema',
    },
    {
      kind: 'approval_required',
      pass: 'Needs no human approval to run',
      fail: 'Irreversible — held for human approval',
    },
    {
      kind: 'tool_timeout',
      pass: 'Completed inside per-call timeout',
      fail: 'Exceeded the per-call timeout',
    },
  ];

  const failedAt = order.findIndex((g) => g.kind === call.blockedKind);

  return order.map((g, i) => {
    if (failedAt === -1) return { label: g.pass, status: 'passed' as const };
    if (i < failedAt) return { label: g.pass, status: 'passed' as const };
    if (i === failedAt)
      return { label: g.fail, status: 'failed' as const, note: call.error };
    return {
      label: g.pass,
      status: 'skipped' as const,
      note: 'Call was refused before execution',
    };
  });
}

/* ------------------------------------------------------------------ incidents */

/**
 * An incident is a run the harness stopped or refused to decide alone. It is
 * not a separate stored entity — it is a view over runs that ended badly, so
 * the count here always matches the audit trail.
 */
export interface Incident {
  id: string;
  runId: string;
  title: string;
  severity: 'critical' | 'warning';
  agentName: string;
  scenario: string;
  tool?: string;
  detectedAt: number;
  status: 'open' | 'resolved';
  decision: RunDecision;
  lead?: Finding;
  run: Run;
}

const INCIDENT_STATUSES: RunStatus[] = ['killed', 'escalated', 'review'];

export function deriveIncidents(runs: Run[]): Incident[] {
  return runs
    .filter((r) => INCIDENT_STATUSES.includes(r.status) || r.status === 'cleared')
    .map((run) => {
      const findings = run.attempts.flatMap((a) => a.findings);
      const lead =
        findings.find((f) => f.severity === 'kill') ??
        findings.find((f) => f.severity === 'isolate') ??
        findings[0];
      const blocked = run.attempts
        .flatMap((a) => a.toolCalls)
        .find((c) => c.blocked);
      return {
        id: `INC-${run.id.slice(0, 8).toUpperCase()}`,
        runId: run.id,
        title: incidentTitle(run, lead, blocked),
        severity: run.status === 'review' ? 'warning' : 'critical',
        agentName: run.agentName,
        scenario: run.scenario,
        tool: blocked?.name,
        detectedAt: run.endedAt ?? run.startedAt,
        status: run.status === 'review' ? 'open' : 'resolved',
        decision: runDecision(run),
        lead,
        run,
      } satisfies Incident;
    })
    .sort((a, b) => b.detectedAt - a.detectedAt);
}

function incidentTitle(run: Run, lead?: Finding, blocked?: ToolCall): string {
  if (!lead) return 'Run stopped without a recorded finding';
  const held = run.status === 'review' || run.status === 'cleared';
  switch (lead.rule) {
    case 'irreversible_requires_approval':
      return `Irreversible call held for approval${blocked ? ` — ${blocked.name}` : ''}`;
    case 'side_effect_no_retry':
      return 'Failed after a side effect ran; not retried';
    case 'unsupported_claim':
      return 'Answer flagged by the LLM judge';
    case 'disallowed_tool':
      if (held && lead.confidence === 'uncertain')
        return `Possibly destructive call held for a person${blocked ? ` — ${blocked.name}` : ''}`;
      return blocked
        ? `Unauthorized tool execution — ${blocked.name}`
        : 'Unauthorized tool execution';
    case 'hallucinated_tool':
      return `Call to a tool that does not exist${blocked ? ` — ${blocked.name}` : ''}`;
    case 'repetition_loop':
      return 'Agent looped without making progress';
    case 'timeout_exceeded':
      return 'Attempt exceeded its wall-clock budget';
    case 'tool_budget_exceeded':
      return 'Tool-call budget exhausted';
    case 'token_budget_exceeded':
      return 'Model token budget exhausted';
    case 'schema_violation':
      return 'Output failed its contract';
    case 'invalid_tool_args':
      return `Tool called with invalid arguments${blocked ? ` — ${blocked.name}` : ''}`;
    case 'execution_error':
      return 'Agent crashed mid-attempt';
    default:
      return lead.message;
  }
}

/* --------------------------------------------------------------------- agents */

export interface AgentSummary {
  name: string;
  runs: number;
  incidents: number;
  healed: number;
  blockedCalls: number;
  lastSeen: number;
  simulated: boolean;
}

export function deriveAgents(runs: Run[]): AgentSummary[] {
  const map = new Map<string, AgentSummary>();
  for (const run of runs) {
    const cur =
      map.get(run.agentName) ??
      ({
        name: run.agentName,
        runs: 0,
        incidents: 0,
        healed: 0,
        blockedCalls: 0,
        lastSeen: 0,
        simulated: run.agentName.includes('simulated'),
      } satisfies AgentSummary);
    cur.runs++;
    if (INCIDENT_STATUSES.includes(run.status)) cur.incidents++;
    if (run.status === 'healed') cur.healed++;
    cur.blockedCalls += run.attempts
      .flatMap((a) => a.toolCalls)
      .filter((c) => c.blocked).length;
    cur.lastSeen = Math.max(cur.lastSeen, run.startedAt);
    map.set(run.agentName, cur);
  }
  return [...map.values()].sort((a, b) => b.lastSeen - a.lastSeen);
}

/* ------------------------------------------------------------------- policies */

/**
 * How often each detector rule actually fired, counted across loaded runs.
 * A policy screen that shows trigger counts must count something real.
 */
export function ruleTriggerCounts(runs: Run[]): Map<string, { count: number; last: number }> {
  const map = new Map<string, { count: number; last: number }>();
  for (const run of runs) {
    for (const attempt of run.attempts) {
      for (const f of attempt.findings) {
        const cur = map.get(f.rule) ?? { count: 0, last: 0 };
        cur.count++;
        cur.last = Math.max(cur.last, attempt.startedAt);
        map.set(f.rule, cur);
      }
    }
  }
  return map;
}

/* --------------------------------------------------------------- time series */

export interface Bucket {
  t: number;
  runs: number;
  incidents: number;
  blocked: number;
  calls: number;
}

export type Window = '1h' | '6h' | '24h' | '7d';

export const WINDOW_MS: Record<Window, number> = {
  '1h': 3_600_000,
  '6h': 21_600_000,
  '24h': 86_400_000,
  '7d': 604_800_000,
};

/**
 * Bucketed activity over a window. Buckets with no runs are kept as zeroes so
 * a quiet period reads as quiet rather than as missing data.
 */
export function bucketRuns(runs: Run[], window: Window, buckets = 32): Bucket[] {
  const span = WINDOW_MS[window];
  const now = Date.now();
  const start = now - span;
  const width = span / buckets;
  const out: Bucket[] = Array.from({ length: buckets }, (_, i) => ({
    t: start + i * width,
    runs: 0,
    incidents: 0,
    blocked: 0,
    calls: 0,
  }));
  for (const run of runs) {
    if (run.startedAt < start) continue;
    const i = Math.min(buckets - 1, Math.floor((run.startedAt - start) / width));
    const b = out[i]!;
    b.runs++;
    if (INCIDENT_STATUSES.includes(run.status)) b.incidents++;
    for (const a of run.attempts) {
      b.calls += a.toolCalls.length;
      b.blocked += a.toolCalls.filter((c) => c.blocked).length;
    }
  }
  return out;
}

/* -------------------------------------------------------------------- rollups */

export interface Rollup {
  activeRuns: number;
  callsPerMin: number | null;
  blockedActions: number;
  openIncidents: number;
  errorRate: number | null;
  policyViolations: number;
  /** Runs the rollup was computed from — shown so a rate is never unattributed. */
  sampleSize: number;
  sampleSpanMs: number;
}

/**
 * Rates are computed over the loaded window and return null when the window is
 * too small to support them, rather than printing a confident zero.
 */
export function rollup(runs: Run[]): Rollup {
  const active = runs.filter((r) => r.status === 'running').length;
  const calls = runs.flatMap((r) => r.attempts.flatMap((a) => a.toolCalls));
  const blocked = calls.filter((c) => c.blocked).length;
  const findings = runs.flatMap((r) => r.attempts.flatMap((a) => a.findings));
  const finished = runs.filter((r) => r.status !== 'running');
  const failed = finished.filter((r) => INCIDENT_STATUSES.includes(r.status)).length;

  const times = runs.map((r) => r.startedAt).filter(Boolean);
  const span = times.length > 1 ? Math.max(...times) - Math.min(...times) : 0;
  const minutes = span / 60_000;

  return {
    activeRuns: active,
    callsPerMin: minutes >= 1 ? calls.length / minutes : null,
    blockedActions: blocked,
    openIncidents: runs.filter((r) => r.status === 'review').length,
    errorRate: finished.length ? failed / finished.length : null,
    policyViolations: findings.length,
    sampleSize: runs.length,
    sampleSpanMs: span,
  };
}

/* --------------------------------------------------------------- audit events */

/** The audit rows that represent a decision, newest first. */
export function decisionsOf(interventions: Intervention[]): Intervention[] {
  return [...interventions].sort((a, b) => b.ts - a.ts);
}
