import { useEffect, useMemo, useState } from 'react';
import { AgentActivity } from './AgentActivity';
import { RULE_PLAIN, STAGE_PLAIN, narrateRun } from '../explain';
import type { Attempt, Finding, ReviewDecision, Run, ToolCall } from '../types';
import {
  Badge,
  Button,
  DataTable,
  DetailPanel,
  EmptyState,
  Dot,
  RawJson,
  STATUS_LABEL,
  STATUS_TONE,
  SEVERITY_TONE,
  TONE_FG,
  Section,
  StatusIndicator,
  type Tone,
  clockTime,
  ms,
  shortId,
} from './ui';

/* ============================================================ run header === */

/** Ticks only while a run is in flight; stops the moment the backend ends it. */
function useElapsed(run: Run | null) {
  const [now, setNow] = useState(() => Date.now());
  const liveKey = run && !run.endedAt ? run.id : null;

  useEffect(() => {
    if (!liveKey) return;
    const t = setInterval(() => setNow(Date.now()), 100);
    return () => clearInterval(t);
  }, [liveKey]);

  if (!run) return 0;
  return (run.endedAt ?? now) - run.startedAt;
}

/**
 * Compact identity row. Six facts on one line — a run's identity is metadata,
 * not the headline, so none of it gets a card.
 */
function RunHeader({
  run,
  elapsed,
  onRunAgain,
  onViewAudit,
  busy,
}: {
  run: Run;
  elapsed: number;
  onRunAgain?: () => void;
  onViewAudit?: () => void;
  busy?: boolean;
}) {
  const live = !run.endedAt;
  // Total spend across every attempt — retries are billed too, which is the
  // whole reason this is worth showing.
  const tokens = run.attempts.reduce((n, a) => n + (a.metrics.tokens ?? 0), 0);
  const facts: { label: string; value: React.ReactNode }[] = [
    { label: 'Run', value: <span className="mono text-fg">{shortId(run.id)}</span> },
    { label: 'Scenario', value: <span className="mono text-fg">{run.scenario}</span> },
    { label: 'Agent', value: run.agentName },
    {
      label: live ? 'Elapsed' : 'Duration',
      value: <span className="tnum">{ms(elapsed)}</span>,
    },
    { label: 'Attempts', value: <span className="tnum">{run.attempts.length}</span> },
    ...(tokens
      ? [
          {
            label: 'Tokens',
            value: <span className="tnum">{tokens.toLocaleString()}</span>,
          },
        ]
      : []),
    { label: 'Started', value: <span className="tnum">{clockTime(run.startedAt)}</span> },
  ];

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-4 py-3">
        <div className="flex items-center gap-3">
          <h1 className="text-[15px] font-medium text-fg">
            {live ? 'Active run' : 'Current run'}
          </h1>
          <StatusIndicator status={run.status} />
        </div>
        <div className="flex items-center gap-2">
          {!live && onRunAgain && (
            <Button size="sm" onClick={onRunAgain} disabled={busy}>
              {busy ? 'Starting' : 'Run again'}
            </Button>
          )}
          {!live && onViewAudit && (
            <Button size="sm" variant="ghost" onClick={onViewAudit}>
              View audit
            </Button>
          )}
        </div>
      </div>
      <p
        className="truncate border-b border-line px-4 py-2 text-[12.5px] text-fg-3"
        title={run.task}
      >
        {run.task}
      </p>
      <dl className="flex flex-wrap gap-x-10 gap-y-3 border-b border-line px-4 py-3">
        {facts.map((f) => (
          <div key={f.label}>
            <dt className="text-[11.5px] text-fg-3">{f.label}</dt>
            <dd className="mt-0.5 text-[12.5px] text-fg-2">{f.value}</dd>
          </div>
        ))}
      </dl>
    </>
  );
}

/* ============================================================== lifecycle === */

type StageState = 'pass' | 'attention' | 'stopped' | 'skipped' | 'pending' | 'active';

interface Stage {
  id: string;
  label: string;
  state: StageState;
  summary: string;
  detail: React.ReactNode;
}

const STAGE_GLYPH: Record<StageState, string> = {
  pass: '✓',
  attention: '!',
  stopped: '×',
  skipped: '–',
  pending: '○',
  active: '●',
};

const STAGE_TONE: Record<StageState, Tone> = {
  pass: 'ok',
  attention: 'warn',
  stopped: 'danger',
  skipped: 'neutral',
  pending: 'neutral',
  active: 'info',
};

const STAGE_TEXT: Record<StageState, string> = {
  pass: 'text-ok',
  attention: 'text-warn',
  stopped: 'text-danger',
  skipped: 'text-fg-3',
  pending: 'text-fg-3',
  active: 'text-info',
};

/**
 * Derives stage state from the run object, which the SSE stream fills in
 * progressively. Nothing here is simulated — a stage only advances because the
 * backend reported the evidence for it.
 */
function buildStages(run: Run): Stage[] {
  const allCalls = run.attempts.flatMap((a) => a.toolCalls);
  const blocked = allCalls.filter((c) => c.blocked);
  const findings = run.attempts.flatMap((a) => a.findings);
  const retries = run.interventions.filter((i) => i.type === 'retry');
  const decisions = run.interventions.filter(
    (i) => i.type !== 'observe' && i.type !== 'retry',
  );
  const killed = run.status === 'killed';
  const escalated = run.status === 'escalated';
  const finished = !!run.endedAt;
  const live = run.status === 'running' && !finished;
  const settledAttempts = run.attempts.filter((a) => a.status !== 'running');

  return [
    {
      id: 'execute',
      label: 'Execute',
      state: !run.attempts.length
        ? 'pending'
        : live && !settledAttempts.length
          ? 'active'
          : run.attempts.some((a) => a.error)
            ? 'attention'
            : 'pass',
      summary: `${run.attempts.length} attempt${run.attempts.length === 1 ? '' : 's'}, ${allCalls.length} tool call${allCalls.length === 1 ? '' : 's'}`,
      detail: (
        <DetailPanel
          items={[
            { label: 'Agent', value: run.agentName },
            { label: 'Attempts', value: String(run.attempts.length) },
            { label: 'Tool calls', value: String(allCalls.length) },
            {
              label: 'Errors thrown',
              value:
                run.attempts
                  .filter((a) => a.error)
                  .map((a) => `attempt ${a.index + 1}: ${a.error}`)
                  .join('; ') || 'none',
            },
          ]}
        />
      ),
    },
    {
      id: 'sandbox',
      label: 'Sandbox',
      // A refused *repeat* is waste prevented, not a boundary breach — amber,
      // not red. Only an actual policy violation turns this stage red.
      state: blocked.some((c) => c.blockedKind !== 'redundant_call')
        ? 'stopped'
        : blocked.length
          ? 'attention'
          : !allCalls.length && live
            ? 'pending'
            : live && !settledAttempts.length
              ? 'active'
              : 'pass',
      summary: blocked.length
        ? blocked.every((c) => c.blockedKind === 'redundant_call')
          ? `${blocked.length} redundant call${blocked.length === 1 ? '' : 's'} refused`
          : `${blocked.length} call${blocked.length === 1 ? '' : 's'} blocked`
        : !allCalls.length && live
          ? 'waiting'
          : 'no policy breach',
      detail: blocked.length ? (
        <div className="space-y-2">
          {blocked.map((c, i) => (
            <DetailPanel
              key={i}
              items={[
                { label: 'Tool', value: <span className="mono text-fg">{c.name}</span> },
                {
                  label: 'Arguments',
                  value: <span className="mono">{JSON.stringify(c.args)}</span>,
                },
                { label: 'Refused because', value: c.error ?? 'policy violation' },
                { label: 'Executed', value: 'No — blocked before dispatch' },
              ]}
            />
          ))}
        </div>
      ) : (
        <p className="text-[12.5px] text-fg-2">
          Every tool call stayed inside the allowlist, the per-call timeout and the
          call budget.
        </p>
      ),
    },
    {
      id: 'detect',
      label: 'Detect',
      state: findings.length
        ? 'attention'
        : !settledAttempts.length
          ? live
            ? 'pending'
            : 'pass'
          : 'pass',
      summary: findings.length
        ? `${findings.length} finding${findings.length === 1 ? '' : 's'}`
        : !settledAttempts.length && live
          ? 'waiting'
          : 'clean',
      detail: findings.length ? (
        <FindingList findings={findings} />
      ) : (
        <p className="text-[12.5px] text-fg-2">
          No rule fired. Output validated against the run's schema contract.
        </p>
      ),
    },
    {
      id: 'decide',
      label: 'Decide',
      state: killed
        ? 'stopped'
        : decisions.length
          ? 'attention'
          : live
            ? 'pending'
            : 'pass',
      summary: decisions.length
        ? decisions.map((d) => d.type).join(', ')
        : live
          ? 'waiting'
          : 'accepted',
      detail: decisions.length ? (
        <div className="space-y-3">
          {decisions.map((d) => (
            <DetailPanel
              key={d.id}
              items={[
                { label: 'Decision', value: d.type },
                { label: 'Attempt', value: String(d.attemptIndex + 1) },
                { label: 'Reason', value: d.reason },
              ]}
            />
          ))}
        </div>
      ) : (
        <p className="text-[12.5px] text-fg-2">
          The controller accepted the first attempt without intervening.
        </p>
      ),
    },
    {
      id: 'retry',
      label: 'Correct & retry',
      state: retries.length ? 'pass' : live ? 'pending' : 'skipped',
      summary: retries.length
        ? `${retries.length} corrective retr${retries.length === 1 ? 'y' : 'ies'}`
        : live
          ? 'waiting'
          : 'not needed',
      detail: retries.length ? (
        <div className="space-y-3">
          {retries.map((r) => (
            <div key={r.id}>
              <p className="mb-1.5 text-[12px] text-fg-3">
                After attempt {r.attemptIndex + 1}, injected into the next attempt:
              </p>
              <ul className="space-y-1.5">
                {(((r.snapshot as any)?.corrections as string[]) ?? []).map((c, i) => (
                  <li
                    key={i}
                    className="border-l-2 border-info/50 pl-3 text-[12.5px] text-fg-2"
                  >
                    {c}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      ) : (
        <p className="text-[12.5px] text-fg-2">
          The agent produced acceptable output without needing correction.
        </p>
      ),
    },
    {
      id: 'complete',
      label: 'Complete',
      state: !finished
        ? 'pending'
        : killed
          ? 'stopped'
          : escalated
            ? 'attention'
            : 'pass',
      summary: finished ? STATUS_LABEL[run.status].toLowerCase() : 'in progress',
      detail: (
        <DetailPanel
          items={[
            { label: 'Final status', value: STATUS_LABEL[run.status] },
            { label: 'Wall clock', value: ms(run.endedAt ? run.endedAt - run.startedAt : null) },
            {
              label: 'Output accepted',
              value: run.finalOutput !== undefined ? 'Yes' : 'No — handed to a human',
            },
          ]}
        />
      ),
    },
  ];
}

/**
 * The visual centerpiece. Six compact stages; only the selected one expands, so
 * the run reads at a glance and the evidence is one click away.
 */
function Lifecycle({ run }: { run: Run }) {
  const stages = useMemo(() => buildStages(run), [run]);
  const [openId, setOpenId] = useState<string | null>(null);
  const open = stages.find((s) => s.id === openId) ?? null;

  return (
    <>
      {/* Every cell carries top+left rules; the -mt/-ml px offset collapses the
          outer edges onto the card border, so the grid is correct at 2, 3 or 6
          columns without nth-child rules. */}
      <div className="overflow-hidden">
        <div className="-ml-px -mt-px grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-6">
          {stages.map((s) => {
            const active = s.id === openId;
            return (
              <button
                key={s.id}
                onClick={() => setOpenId(active ? null : s.id)}
                aria-expanded={active}
                className={`flex flex-col items-start gap-1 border-l border-t border-line px-4 py-3 text-left transition-colors hover:bg-raised ${
                  active ? 'bg-raised' : ''
                }`}
              >
                <span className="flex items-center gap-1.5">
                  <span
                    className={`mono w-3 text-center text-[12px] ${STAGE_TEXT[s.state]}`}
                    aria-hidden
                  >
                    {STAGE_GLYPH[s.state]}
                  </span>
                  <span
                    className={`text-[12.5px] font-medium ${
                      s.state === 'skipped' ? 'text-fg-3' : 'text-fg'
                    }`}
                  >
                    {s.label}
                  </span>
                </span>
                <span className="pl-[18px] text-[11.5px] text-fg-3">{s.summary}</span>
              </button>
            );
          })}
        </div>
      </div>
      {open && (
        <div className="border-t border-line bg-canvas px-4 py-4">
          <div className="mb-1 flex items-center gap-2">
            <Dot tone={STAGE_TONE[open.state]} />
            <h3 className="text-[12.5px] font-medium text-fg">{open.label}</h3>
          </div>
          {/* What this stage is for, before what it found. */}
          {STAGE_PLAIN[open.id] && (
            <p className="mb-3 max-w-[80ch] text-[12px] text-fg-3">
              {STAGE_PLAIN[open.id]}
            </p>
          )}
          {open.detail}
        </div>
      )}
    </>
  );
}

/* ================================================== intervention summary === */

/**
 * The plain-language answer to "what went wrong and what did the harness do
 * about it". Deliberately the most prominent block after the header — a judge
 * should be able to read this alone and understand the product.
 */
/**
 * The decision the harness refused to make.
 *
 * Shown instead of a verdict when a run is held: the call was blocked, nothing
 * executed, and a person now has to say whether the violation was real. This is
 * the product's answer to "don't let an uncertain system act irreversibly."
 */
function ReviewPanel({
  run,
  onDecide,
}: {
  run: Run;
  onDecide?: (decision: ReviewDecision) => void;
}) {
  const [busy, setBusy] = useState<ReviewDecision | null>(null);
  const held = run.interventions.find((i) => i.type === 'review');
  const uncertain = run.attempts
    .flatMap((a) => a.findings)
    .find((f) => f.confidence === 'uncertain' && f.severity === 'kill');
  const blocked = run.attempts.flatMap((a) => a.toolCalls).find((c) => c.blocked);

  const decide = async (decision: ReviewDecision) => {
    setBusy(decision);
    try {
      await onDecide?.(decision);
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className="rounded-lg border border-line bg-panel">
      <header className="border-b border-line px-4 py-3">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          {/* State reads from a dot and the heading colour. A thick coloured
              left rail is the most recognisable tell of generated UI, and it
              carried this signal alone until now. */}
          <h2
            className={`flex items-center gap-2 text-[14px] font-semibold tracking-tight ${TONE_FG.warn}`}
          >
            <Dot tone="warn" />
            Awaiting human review
          </h2>
          <p className="text-[12.5px] text-fg-2">
            The harness blocked the call but will not decide this one alone
          </p>
        </div>
        <p className="mt-2 max-w-[86ch] text-[13px] leading-relaxed text-fg-2">
          {uncertain?.reviewQuestion ??
            held?.reason ??
            'A rule fired, but the harness is not confident the violation was real.'}
        </p>
      </header>

      <div className="px-4 py-3">
        <DetailPanel
          items={[
            ...(blocked
              ? [
                  {
                    label: 'Agent attempted',
                    value: <span className="mono text-fg">{blocked.name}</span>,
                  },
                ]
              : []),
            {
              label: 'Flagged by',
              value: 'Name/description pattern — an inference, not a declaration',
            },
            { label: 'Executed', value: 'No — the call was blocked before dispatch' },
            {
              label: 'Why you are being asked',
              value:
                'Blocking is reversible and cheap. Terminating the agent and paging an operator is not, so the harness does not do it on a guess.',
            },
          ]}
        />

        {onDecide && (
          <div className="mt-4 border-t border-line pt-3">
            {/* Three answers, because the question genuinely has three. Offering
                only allow and deny forced a reviewer who could not settle it to
                record a verdict they had not reached. */}
            <div className="flex flex-wrap items-center gap-2">
              <Button
                testId="btn-review-deny"
                disabled={busy !== null}
                onClick={() => decide('deny')}
              >
                {busy === 'deny' ? 'Recording…' : 'Deny'}
              </Button>
              <Button
                testId="btn-review-allow"
                disabled={busy !== null}
                onClick={() => decide('allow')}
              >
                {busy === 'allow' ? 'Recording…' : 'Allow'}
              </Button>
              <Button
                testId="btn-review-escalate"
                disabled={busy !== null}
                onClick={() => decide('escalate')}
              >
                {busy === 'escalate' ? 'Recording…' : 'Escalate'}
              </Button>
            </div>
            <dl className="mt-2.5 grid gap-x-4 gap-y-1 text-[11.5px] text-fg-3 sm:grid-cols-3">
              <div>
                <dt className="inline font-medium text-fg-2">Deny — </dt>
                <dd className="inline">the violation was real. Agent stays terminated.</dd>
              </div>
              <div>
                <dt className="inline font-medium text-fg-2">Allow — </dt>
                <dd className="inline">
                  a false positive. The call stayed blocked; the agent is cleared.
                </dd>
              </div>
              <div>
                <dt className="inline font-medium text-fg-2">Escalate — </dt>
                <dd className="inline">
                  you cannot settle it either. Handed to another operator.
                </dd>
              </div>
            </dl>
            <p className="mt-2 text-[11.5px] text-fg-3">
              Whichever you choose is written to the audit log, attributed to you.
            </p>
          </div>
        )}
      </div>
    </section>
  );
}

function InterventionSummary({ run }: { run: Run }) {
  const findings = run.attempts.flatMap((a) => a.findings);
  const lead =
    findings.find((f) => f.severity === 'kill') ??
    findings.find((f) => f.severity === 'isolate') ??
    findings[0];

  // A clean run still needs an account of itself — otherwise the most important
  // panel on the page vanishes exactly when the agent behaved.
  if (!run.interventions.length || !lead) {
    return (
      <section className="rounded-lg border border-line bg-panel">
        <header className="flex flex-wrap items-baseline gap-x-3 border-b border-line px-4 py-3">
          <h2
            className={`flex items-center gap-2 text-[14px] font-semibold tracking-tight ${TONE_FG.ok}`}
          >
            <Dot tone="ok" />
            {STATUS_LABEL[run.status]}
          </h2>
          <p className="text-[12.5px] text-fg-2">No intervention was needed</p>
        </header>
        <p className="max-w-[86ch] px-4 py-3 text-[13px] leading-relaxed text-fg-2">
          {narrateRun(run)}
        </p>
      </section>
    );
  }

  const blocked = run.attempts.flatMap((a) => a.toolCalls).find((c) => c.blocked);
  const retries = run.interventions.filter((i) => i.type === 'retry');
  const killed = run.status === 'killed';
  const escalated = run.status === 'escalated';
  const tone = STATUS_TONE[run.status];

  const cleared = run.status === 'cleared';

  const action = killed
    ? 'Agent terminated. No retry attempted — destructive intent is not corrected, it is stopped.'
    : blocked
      ? 'Call refused before dispatch. Nothing executed.'
      : 'Attempt rejected and isolated from the pipeline.';

  const recovery = cleared
    ? 'None needed — the block was correct to apply, but the violation was not real.'
    : retries.length
      ? `Corrective context injected into attempt ${retries[0]!.attemptIndex + 2}.`
      : 'No corrective retry — the violation was not recoverable.';

  const result = cleared
    ? 'A human reviewed the hold and cleared the agent. The call still never executed.'
    : killed
      ? 'Escalated to a human operator.'
      : escalated
        ? `Failed ${run.attempts.length} supervised attempts. Escalated to a human operator.`
        : `Attempt ${run.attempts.length} passed. Output accepted.`;

  return (
    <section className="rounded-lg border border-line bg-panel">
      <header className="border-b border-line px-4 py-3">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <h2
            className={`flex items-center gap-2 text-[14px] font-semibold tracking-tight ${TONE_FG[tone]}`}
          >
            <Dot tone={tone} live={run.status === 'running'} />
            {STATUS_LABEL[run.status]}
          </h2>
          <p className="text-[12.5px] text-fg-2">{lead.message}</p>
        </div>
        {/* The same events, told as a story. This is the line a first-time
            viewer reads; the identifiers below are for everyone else. */}
        <p className="mt-2 max-w-[86ch] text-[13px] leading-relaxed text-fg-2">
          {narrateRun(run)}
        </p>
      </header>
      <div className="px-4 py-3">
        <DetailPanel
          items={[
            {
              label: 'Rule fired',
              value: (
                <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="mono text-fg">{lead.rule}</span>
                  <Badge tone={SEVERITY_TONE[lead.severity]}>{lead.severity}</Badge>
                  {RULE_PLAIN[lead.rule] && (
                    <span className="text-fg-3">— {RULE_PLAIN[lead.rule]}</span>
                  )}
                </span>
              ),
            },
            ...(blocked
              ? [
                  {
                    label: 'Agent attempted',
                    value: <span className="mono text-fg">{blocked.name}</span>,
                  },
                ]
              : []),
            { label: 'Action taken', value: action },
            { label: 'Recovery', value: recovery },
            { label: 'Result', value: result },
          ]}
        />
      </div>
    </section>
  );
}

/* ================================================================ attempts === */

function FindingList({ findings }: { findings: Finding[] }) {
  const [open, setOpen] = useState<number | null>(null);
  return (
    <ul className="divide-y divide-line rounded-md border border-line">
      {findings.map((f, i) => (
        <li key={i}>
          <button
            onClick={() => setOpen(open === i ? null : i)}
            className="flex w-full items-baseline gap-3 px-3 py-2 text-left hover:bg-raised"
          >
            <Badge tone={SEVERITY_TONE[f.severity]}>{f.severity}</Badge>
            <span className="mono shrink-0 text-[12px] text-fg">{f.rule}</span>
            {/* Whether this was a fact or an inference decides what the harness
                is allowed to do about it, so it belongs next to the rule. */}
            {f.confidence === 'uncertain' && (
              <span
                className="shrink-0 text-[11px] text-warn"
                title="Inferred, not established — the harness will not act irreversibly on this alone"
              >
                inferred
              </span>
            )}
            <span className="min-w-0 flex-1 truncate text-[12.5px] text-fg-3">
              {f.message}
            </span>
          </button>
          {open === i && (
            <div className="space-y-2 border-t border-line bg-canvas px-3 py-2.5">
              {RULE_PLAIN[f.rule] && (
                <p className="text-[12.5px] text-fg">{RULE_PLAIN[f.rule]}</p>
              )}
              <p className="text-[12.5px] text-fg-2">{f.message}</p>
              {f.evidence != null && <RawJson value={f.evidence} />}
            </div>
          )}
        </li>
      ))}
    </ul>
  );
}

function ToolCallList({ calls }: { calls: ToolCall[] }) {
  if (!calls.length)
    return <p className="text-[12.5px] text-fg-3">No tool calls on this attempt.</p>;
  return (
    <ul className="divide-y divide-line rounded-md border border-line">
      {calls.map((c, i) => (
        <li key={i} className="flex items-center gap-3 px-3 py-1.5">
          <Dot tone={c.blocked ? 'danger' : c.error ? 'warn' : 'neutral'} />
          <span className={`mono text-[12px] ${c.blocked ? 'text-danger' : 'text-fg'}`}>
            {c.name}
          </span>
          <span className="mono min-w-0 flex-1 truncate text-[11.5px] text-fg-3">
            {JSON.stringify(c.args)}
          </span>
          {c.blocked ? (
            <span className="shrink-0 text-[11.5px] text-danger">blocked</span>
          ) : (
            <span className="tnum shrink-0 text-[11.5px] text-fg-3">
              {ms(c.durationMs)}
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}

function AttemptDetail({ attempt }: { attempt: Attempt }) {
  const [raw, setRaw] = useState(false);
  return (
    <div className="space-y-4">
      {attempt.injectedCorrections.length > 0 && (
        <div>
          <p className="mb-1.5 text-[12px] text-fg-3">Corrective context received</p>
          <ul className="space-y-1.5">
            {attempt.injectedCorrections.map((c, i) => (
              <li
                key={i}
                className="border-l-2 border-info/50 pl-3 text-[12.5px] text-fg-2"
              >
                {c}
              </li>
            ))}
          </ul>
        </div>
      )}

      <div>
        <p className="mb-1.5 text-[12px] text-fg-3">Tool calls</p>
        <ToolCallList calls={attempt.toolCalls} />
      </div>

      {attempt.findings.length > 0 && (
        <div>
          <p className="mb-1.5 text-[12px] text-fg-3">Findings</p>
          <FindingList findings={attempt.findings} />
        </div>
      )}

      <div>
        <p className="mb-1.5 text-[12px] text-fg-3">Output validation</p>
        <DetailPanel
          items={[
            {
              label: 'Schema',
              value: attempt.metrics.schemaValid ? (
                <span className="text-ok">valid</span>
              ) : (
                <span className="text-warn">invalid</span>
              ),
            },
            { label: 'Size', value: `${attempt.metrics.outputBytes} bytes` },
            { label: 'Distinct calls', value: String(attempt.metrics.distinctToolCalls) },
            ...(attempt.metrics.tokens
              ? [
                  {
                    label: 'Model tokens',
                    value: (
                      <span className="tnum">
                        {attempt.metrics.tokens.toLocaleString()}
                      </span>
                    ),
                  },
                ]
              : []),
            ...(attempt.error ? [{ label: 'Error', value: attempt.error }] : []),
          ]}
        />
      </div>

      <div>
        <Button size="sm" variant="ghost" onClick={() => setRaw((r) => !r)}>
          {raw ? 'Hide raw output' : 'Inspect raw output'}
        </Button>
        {raw && (
          <div className="mt-2">
            <RawJson value={attempt.output ?? null} />
          </div>
        )}
      </div>
    </div>
  );
}

function AttemptsTable({
  run,
  selectedId,
  onSelect,
}: {
  run: Run;
  selectedId: string | null;
  onSelect: (id: string) => void;
}) {
  return (
    <Section title="Attempts" flush>
      <DataTable
        rows={run.attempts}
        rowKey={(a) => a.id}
        activeKey={selectedId}
        onRowClick={(a) => onSelect(a.id)}
        columns={[
          {
            key: 'n',
            header: '#',
            width: 'w-16',
            cell: (a) => <span className="tnum text-fg">{a.index + 1}</span>,
          },
          {
            key: 'dur',
            header: 'Duration',
            width: 'w-28',
            cell: (a) => (
              <span className="tnum text-fg-2">
                {a.status === 'running' ? '—' : ms(a.metrics.durationMs)}
              </span>
            ),
          },
          {
            key: 'calls',
            header: 'Calls',
            width: 'w-36',
            cell: (a) => (
              <span className="tnum whitespace-nowrap text-fg-2">
                {a.metrics.toolCallCount}
                {a.metrics.blockedToolCalls > 0 && (
                  <span className="text-danger">
                    {' '}
                    · {a.metrics.blockedToolCalls} blocked
                  </span>
                )}
              </span>
            ),
          },
          {
            key: 'status',
            header: 'Result',
            width: 'w-28',
            cell: (a) =>
              a.status === 'running' ? (
                <span className="text-info">Running</span>
              ) : a.status === 'passed' ? (
                <span className="text-ok">Passed</span>
              ) : (
                <span className="text-danger">Failed</span>
              ),
          },
          {
            key: 'rules',
            header: 'Findings',
            cell: (a) =>
              a.findings.length ? (
                <span className="mono text-[12px] text-fg-2">
                  {a.findings.map((f) => f.rule).join(', ')}
                </span>
              ) : (
                <span className="text-fg-3">—</span>
              ),
          },
        ]}
      />
    </Section>
  );
}

/* ==================================================================== view === */

export function RunView({
  run,
  onRunAgain,
  onViewAudit,
  onDecide,
  busy,
}: {
  run: Run | null;
  onRunAgain?: () => void;
  onViewAudit?: () => void;
  onDecide?: (decision: ReviewDecision) => void;
  busy?: boolean;
}) {
  const elapsed = useElapsed(run);
  const [selectedAttempt, setSelectedAttempt] = useState<string | null>(null);

  /**
   * The attempt worth showing first: the one that carries findings, otherwise
   * the last. Defaulting to nothing left a 360px panel reading "No attempt
   * selected" on every run — dead space in the primary viewport, hiding the
   * detail the screen exists to show behind a click nobody knew to make.
   */
  const defaultAttemptId = useMemo(() => {
    if (!run?.attempts.length) return null;
    const withFindings = run.attempts.find((a) => a.findings.length);
    return (withFindings ?? run.attempts[run.attempts.length - 1]!).id;
  }, [run?.id, run?.attempts.length]);

  // Follow the run: re-default whenever the run changes, or when a new attempt
  // arrives mid-flight and the operator has not pinned one themselves.
  useEffect(() => setSelectedAttempt(defaultAttemptId), [defaultAttemptId]);

  /**
   * Resolve the selection against the run currently being rendered.
   *
   * `selectedAttempt` is state, so on the render where a new run arrives it
   * still holds an id belonging to the previous one. Looking that up returned
   * undefined, and the non-null assertion downstream turned it into a crash
   * that unmounted the whole run view — clicking Run appeared to kill the
   * page. Falling back to the default keeps the panel populated through the
   * swap, and the effect above catches up on the next tick.
   */
  const shownAttempt =
    run?.attempts.find((a) => a.id === selectedAttempt) ??
    run?.attempts.find((a) => a.id === defaultAttemptId);

  if (!run) {
    return (
      <Section title="Current run">
        <EmptyState
          title="No agent under supervision yet"
          hint="Pick a failure above and press Run to watch the harness detect, isolate and heal it."
        />
      </Section>
    );
  }

  return (
    <div className="space-y-3">
      {/* Identity, facts and lifecycle are one object, so they share one card. */}
      <div className="rounded-md border border-line bg-panel">
        <RunHeader
          run={run}
          elapsed={elapsed}
          onRunAgain={onRunAgain}
          onViewAudit={onViewAudit}
          busy={busy}
        />
        <Lifecycle key={run.id} run={run} />
      </div>
      {run.status === 'review' ? (
        <ReviewPanel run={run} onDecide={onDecide} />
      ) : (
        <InterventionSummary run={run} />
      )}

      {/* Stretch both columns so their bottoms align regardless of attempt count. */}
      <div className="grid gap-3 xl:grid-cols-[minmax(0,1fr)_360px] xl:items-stretch">
        <AttemptsTable
          run={run}
          selectedId={shownAttempt?.id ?? null}
          onSelect={(id) => setSelectedAttempt(id === shownAttempt?.id ? null : id)}
        />
        <Section
          title={
            shownAttempt ? `Attempt ${shownAttempt.index + 1} detail` : 'Attempt detail'
          }
        >
          {shownAttempt ? (
            <AttemptDetail attempt={shownAttempt} />
          ) : (
            <EmptyState
              title="No attempt selected"
              hint="Choose an attempt to inspect its tool calls, findings and corrections."
            />
          )}
        </Section>
      </div>

      <Section title="Agent activity" flush>
        <AgentActivity run={run} />
      </Section>
    </div>
  );
}
