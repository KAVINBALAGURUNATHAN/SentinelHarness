import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { AgentActivity } from './AgentActivity';
import { INTERVENTION_PLAIN, RULE_PLAIN, STAGE_PLAIN, narrateRun } from '../explain';
import type { Attempt, Finding, JudgeRecord, ReviewDecision, Run, ToolCall } from '../types';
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
  Section,
  StatusIndicator,
  type Tone,
  clockTime,
  ms,
  shortId,
} from './ui';

/* ========================================================= local pieces === */

/** Sub-heading inside a panel: sentence case, medium weight, body size. */
function SubHeading({ children }: { children: ReactNode }) {
  return <h3 className="mb-1.5 text-[13px] font-medium text-fg-2">{children}</h3>;
}

/**
 * Incident-style key/value rows. Labels in a fixed column, hairline between
 * rows, so a summary reads like a record rather than a paragraph.
 */
function KeyValues({ items }: { items: { label: string; value: ReactNode }[] }) {
  return (
    <dl className="divide-y divide-line/60">
      {items.map((i) => (
        <div
          key={i.label}
          className="grid gap-x-6 gap-y-0.5 py-1.5 sm:grid-cols-[150px_minmax(0,1fr)]"
        >
          <dt className="text-[13px] text-fg-3">{i.label}</dt>
          <dd className="min-w-0 text-[13.5px] text-fg-2">{i.value}</dd>
        </div>
      ))}
    </dl>
  );
}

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
 * Compact identity row. A run's identity is metadata, not the headline, so the
 * facts sit on one line under the title rather than in cards.
 */
function RunHeader({
  run,
  elapsed,
  onRunAgain,
  onViewAudit,
  onViewCalls,
  busy,
}: {
  run: Run;
  elapsed: number;
  onRunAgain?: () => void;
  onViewAudit?: () => void;
  onViewCalls?: () => void;
  busy?: boolean;
}) {
  const live = !run.endedAt;
  // Total spend across every attempt — retries are billed too, which is the
  // whole reason this is worth showing.
  const tokens = run.attempts.reduce((n, a) => n + (a.metrics.tokens ?? 0), 0);
  const facts: { label: string; value: ReactNode }[] = [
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
    <div className="border-b border-line px-3.5 py-2.5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <h1 className="text-[14px] font-semibold text-fg">
            {live ? 'Running now' : 'Run summary'}
          </h1>
          <StatusIndicator status={run.status} />
        </div>
        <div className="flex items-center gap-2">
          {onViewCalls && (
            <Button size="sm" variant="ghost" onClick={onViewCalls}>
              View all tool calls
            </Button>
          )}
          {!live && onViewAudit && (
            <Button size="sm" variant="ghost" onClick={onViewAudit}>
              View audit log
            </Button>
          )}
          {!live && onRunAgain && (
            <Button size="sm" onClick={onRunAgain} disabled={busy}>
              {busy ? 'Starting' : 'Run again'}
            </Button>
          )}
        </div>
      </div>
      <p className="mt-0.5 truncate text-[13px] text-fg-3" title={run.task}>
        {run.task}
      </p>
      <dl className="mt-2 flex flex-wrap gap-x-8 gap-y-1.5">
        {facts.map((f) => (
          <div key={f.label} className="flex items-baseline gap-2">
            <dt className="text-[12.5px] text-fg-3">{f.label}</dt>
            <dd className="text-[13.5px] text-fg-2">{f.value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

/* ============================================================== lifecycle === */

type StageState = 'pass' | 'attention' | 'stopped' | 'skipped' | 'pending' | 'active';

interface Stage {
  id: string;
  label: string;
  state: StageState;
  summary: string;
  detail: ReactNode;
}

const STAGE_TONE: Record<StageState, Tone> = {
  pass: 'ok',
  attention: 'warn',
  stopped: 'danger',
  skipped: 'neutral',
  pending: 'neutral',
  active: 'info',
};

const STAGE_STATE_LABEL: Record<StageState, string> = {
  pass: 'passed',
  attention: 'needs attention',
  stopped: 'stopped',
  skipped: 'skipped',
  pending: 'pending',
  active: 'in progress',
};

/**
 * Step marker. Settled stages carry a filled state dot; stages that have not
 * happened (pending, skipped) are a hollow ring, so "not yet" never borrows a
 * state colour.
 */
function StageMarker({ state }: { state: StageState }) {
  if (state === 'pending' || state === 'skipped') {
    return (
      <span
        className="inline-block h-2 w-2 shrink-0 rounded-full border border-fg-3/70"
        aria-hidden
      />
    );
  }
  return (
    <span className="inline-flex h-2 w-2 shrink-0 items-center justify-center">
      <Dot tone={STAGE_TONE[state]} live={state === 'active'} />
    </span>
  );
}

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
        <KeyValues
          items={[
            { label: 'Agent', value: run.agentName },
            { label: 'Attempts', value: <span className="tnum">{run.attempts.length}</span> },
            { label: 'Tool calls', value: <span className="tnum">{allCalls.length}</span> },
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
        <div className="space-y-3">
          {blocked.map((c, i) => (
            <KeyValues
              key={i}
              items={[
                { label: 'Tool', value: <span className="mono text-fg">{c.name}</span> },
                {
                  label: 'Arguments',
                  value: (
                    <span className="mono break-all text-[12.5px]">
                      {JSON.stringify(c.args)}
                    </span>
                  ),
                },
                ...(c.blockedKind
                  ? [
                      {
                        label: 'Gate',
                        value: <span className="mono">{c.blockedKind}</span>,
                      },
                    ]
                  : []),
                { label: 'Refused because', value: c.error ?? 'policy violation' },
                { label: 'Executed', value: 'No — blocked before dispatch' },
              ]}
            />
          ))}
        </div>
      ) : (
        <p className="text-[13.5px] text-fg-2">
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
        <p className="text-[13.5px] text-fg-2">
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
            <KeyValues
              key={d.id}
              items={[
                {
                  label: 'Decision',
                  value: (
                    <span>
                      <span className="mono text-fg">{d.type}</span>
                      {INTERVENTION_PLAIN[d.type] && (
                        <span className="ml-2 text-fg-3">{INTERVENTION_PLAIN[d.type]}</span>
                      )}
                    </span>
                  ),
                },
                { label: 'Attempt', value: <span className="tnum">{d.attemptIndex + 1}</span> },
                { label: 'Reason', value: d.reason },
              ]}
            />
          ))}
        </div>
      ) : (
        <p className="text-[13.5px] text-fg-2">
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
              <p className="mb-1.5 text-[13px] text-fg-3">
                After attempt {r.attemptIndex + 1}, injected into the next attempt:
              </p>
              <CorrectionList
                items={((r.snapshot as any)?.corrections as string[]) ?? []}
              />
            </div>
          ))}
        </div>
      ) : (
        <p className="text-[13.5px] text-fg-2">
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
        <KeyValues
          items={[
            { label: 'Final status', value: <StatusIndicator status={run.status} /> },
            {
              label: 'Wall clock',
              value: (
                <span className="tnum">
                  {ms(run.endedAt ? run.endedAt - run.startedAt : null)}
                </span>
              ),
            },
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
 * Lifecycle stepper. Six steps on one line joined by a hairline; each is a
 * state marker, a label and a one-line summary. Only the selected step expands,
 * so the run reads at a glance and the evidence is one click away.
 */
function Lifecycle({ run }: { run: Run }) {
  const stages = useMemo(() => buildStages(run), [run]);
  const [openId, setOpenId] = useState<string | null>(null);
  const open = stages.find((s) => s.id === openId) ?? null;

  return (
    <>
      <ol className="grid grid-cols-2 gap-y-1 px-1.5 py-1.5 sm:grid-cols-3 xl:grid-cols-6">
        {stages.map((s, i) => {
          const active = s.id === openId;
          const last = i === stages.length - 1;
          return (
            <li key={s.id} className="min-w-0">
              <button
                onClick={() => setOpenId(active ? null : s.id)}
                aria-expanded={active}
                title={`${s.label}: ${STAGE_STATE_LABEL[s.state]}`}
                className={`group flex w-full flex-col items-stretch rounded px-2 py-1.5 text-left transition-colors hover:bg-white/[0.03] focus:outline-none focus-visible:ring-1 focus-visible:ring-info ${
                  active ? 'bg-white/[0.04]' : ''
                }`}
              >
                <span className="flex items-center gap-2">
                  <StageMarker state={s.state} />
                  <span
                    className={`shrink-0 text-[13.5px] font-medium ${
                      s.state === 'skipped' || s.state === 'pending'
                        ? 'text-fg-3'
                        : 'text-fg'
                    }`}
                  >
                    {s.label}
                  </span>
                  {!last && <span className="ml-1 h-px flex-1 bg-line" aria-hidden />}
                </span>
                <span className="mt-0.5 truncate pl-4 text-[12.5px] text-fg-3">
                  {s.summary}
                </span>
              </button>
            </li>
          );
        })}
      </ol>
      {open && (
        <div className="border-t border-line px-3.5 py-3">
          <div className="flex flex-wrap items-baseline gap-x-3">
            <h3 className="text-[13.5px] font-medium text-fg">{open.label}</h3>
            <span className="text-[12.5px] text-fg-3">{STAGE_STATE_LABEL[open.state]}</span>
          </div>
          {/* What this stage is for, before what it found. */}
          {STAGE_PLAIN[open.id] && (
            <p className="mb-2 mt-0.5 max-w-[80ch] text-[13px] text-fg-3">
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
  const judgeFinding = run.attempts
    .flatMap((a) => a.findings)
    .find((f) => f.rule === 'unsupported_claim');
  const judgeModel = run.attempts.find((a) => a.judge)?.judge?.model;
  // An irreversible call held for approval: a request for authorisation, not
  // a suspected violation, so every line of this panel reads differently.
  const approvalFinding = run.attempts
    .flatMap((a) => a.findings)
    .find((f) => f.rule === 'irreversible_requires_approval');
  const approvalCall = approvalFinding
    ? run.attempts.flatMap((a) => a.toolCalls).find((c) => c.blockedKind === 'approval_required')
    : undefined;
  const uncertain =
    judgeFinding ??
    approvalFinding ??
    run.attempts
      .flatMap((a) => a.findings)
      .find((f) => f.confidence === 'uncertain' && f.severity === 'kill');
  const blocked = judgeFinding
    ? undefined
    : run.attempts.flatMap((a) => a.toolCalls).find((c) => c.blocked);

  const decide = async (decision: ReviewDecision) => {
    setBusy(decision);
    try {
      await onDecide?.(decision);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="border-t border-line px-3.5 py-3">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h2 className="flex items-center gap-2 text-[14px] font-semibold text-fg">
          <Dot tone="warn" />
          Awaiting human review
        </h2>
        <p className="text-[13.5px] text-fg-3">
          {judgeFinding
            ? 'The answer is withheld; an LLM judge flagged it and a person decides'
            : approvalFinding
              ? 'An irreversible call is held before it runs; a person approves or denies it'
              : 'The harness blocked the call but will not decide this one alone'}
        </p>
      </div>
      <p className="mt-1.5 max-w-[86ch] text-[14px] leading-relaxed text-fg-2">
        {uncertain?.reviewQuestion ??
          held?.reason ??
          'A rule fired, but the harness is not confident the violation was real.'}
      </p>

      <div className="mt-2.5">
        <KeyValues
          items={[
            ...(uncertain
              ? [
                  {
                    label: 'Rule fired',
                    value: (
                      <span className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                        <span className="mono text-fg">{uncertain.rule}</span>
                        {RULE_PLAIN[uncertain.rule] && (
                          <span className="text-fg-3">{RULE_PLAIN[uncertain.rule]}</span>
                        )}
                      </span>
                    ),
                  },
                ]
              : []),
            ...(blocked
              ? [
                  {
                    label: 'Agent attempted',
                    value: <span className="mono text-fg">{blocked.name}</span>,
                  },
                ]
              : []),
            ...(approvalFinding
              ? [
                  {
                    label: 'Side effect',
                    value: (
                      <span>
                        <span className="mono text-fg">
                          {approvalCall?.sideEffect ?? 'irreversible'}
                        </span>{' '}
                        <span className="text-fg-3">
                          {approvalCall?.sideEffectSource ?? 'declared'} — cannot be undone once it
                          runs
                        </span>
                      </span>
                    ),
                  },
                  ...(approvalCall
                    ? [
                        {
                          label: 'Arguments',
                          value: (
                            <span className="mono break-all text-fg-2">
                              {JSON.stringify(approvalCall.args)}
                            </span>
                          ),
                        },
                      ]
                    : []),
                  { label: 'Executed', value: 'No — held before dispatch. The run is paused.' },
                  {
                    label: 'Why you are asked',
                    value:
                      'The tool is permitted, but an irreversible action never runs on the agent\'s say-so, and it is never retried.',
                  },
                ]
              : judgeFinding
              ? [
                  {
                    label: 'Flagged by',
                    value: (
                      <span>
                        Optional LLM judge
                        {judgeModel && <span className="mono text-fg"> {judgeModel}</span>} — a
                        model's opinion, not a fact
                      </span>
                    ),
                  },
                  {
                    label: 'Executed',
                    value: 'Yes — every tool call passed the rules and ran. Only the final answer is withheld.',
                  },
                  {
                    label: 'Why you are asked',
                    value:
                      'A judge can be wrong. Retrying would coach the agent with a verdict nobody checked, and killing it would act on a guess.',
                  },
                ]
              : [
                  {
                    label: 'Flagged by',
                    value: 'Name/description pattern — an inference, not a declaration',
                  },
                  { label: 'Executed', value: 'No — the call was blocked before dispatch' },
                  {
                    label: 'Why you are asked',
                    value:
                      'Blocking is reversible and cheap. Terminating the agent and paging an operator is not, so the harness does not do it on a guess.',
                  },
                ]),
          ]}
        />
      </div>

      {onDecide && (
        <div className="mt-3 border-t border-line pt-3">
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
            <span className="text-[12.5px] text-fg-3">
              Whichever you choose is written to the audit log, attributed to you.
            </span>
          </div>
          <dl className="mt-2.5 grid gap-x-4 gap-y-1 text-[12.5px] text-fg-3 sm:grid-cols-3">
            <div>
              <dt className="inline font-medium text-fg-2">Deny — </dt>
              <dd className="inline">
                {judgeFinding
                  ? 'the answer is unsupported. It is rejected.'
                  : approvalFinding
                    ? 'the call never runs. The run is stopped.'
                    : 'the violation was real. Agent stays terminated.'}
              </dd>
            </div>
            <div>
              <dt className="inline font-medium text-fg-2">Allow — </dt>
              <dd className="inline">
                {judgeFinding
                  ? 'the judge was wrong. The answer is released.'
                  : approvalFinding
                    ? 'the call runs exactly once, now. It is not retried.'
                    : 'a false positive. The call stayed blocked; the agent is cleared.'}
              </dd>
            </div>
            <div>
              <dt className="inline font-medium text-fg-2">Escalate — </dt>
              <dd className="inline">
                you cannot settle it either. Handed to another operator.
              </dd>
            </div>
          </dl>
        </div>
      )}
    </div>
  );
}

/**
 * The plain-language answer to "what went wrong and what did the harness do
 * about it", laid out like an incident record: outcome line, narrative, then
 * aligned key/value rows with each identifier glossed beside it.
 */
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
      <div className="border-t border-line px-3.5 py-3">
        <div className="flex flex-wrap items-baseline gap-x-3">
          <h2 className="flex items-center gap-2 text-[14px] font-semibold text-fg">
            <Dot tone={STATUS_TONE[run.status]} live={run.status === 'running'} />
            {STATUS_LABEL[run.status]}
          </h2>
          <p className="text-[13.5px] text-fg-3">No intervention was needed</p>
        </div>
        <p className="mt-1.5 max-w-[86ch] text-[14px] leading-relaxed text-fg-2">
          {narrateRun(run)}
        </p>
      </div>
    );
  }

  const blocked = run.attempts.flatMap((a) => a.toolCalls).find((c) => c.blocked);
  const retries = run.interventions.filter((i) => i.type === 'retry');
  const killed = run.status === 'killed';
  const escalated = run.status === 'escalated';
  const tone = STATUS_TONE[run.status];
  const cleared = run.status === 'cleared';
  const decisive =
    [...run.interventions].reverse().find((i) => i.type !== 'observe') ?? null;

  const judged = lead.rule === 'unsupported_claim';
  const approval = findings.some((f) => f.rule === 'irreversible_requires_approval');
  const approvedRan = !!(
    [...run.interventions].reverse().find((i) => i.type === 'human_decision')?.snapshot as
      | { executed?: unknown }
      | undefined
  )?.executed;
  const noRetry = findings.some((f) => f.rule === 'side_effect_no_retry');
  // Only warnings fired and the answer was accepted: nothing was rejected.
  const warnOnly = lead.severity === 'warning' && run.status === 'healthy';
  const action = approval
    ? approvedRan
      ? 'Irreversible call held before dispatch, then executed once on a human approval.'
      : 'Irreversible call held before dispatch. It has not run.'
    : noRetry
    ? 'Attempt rejected. A call that changes something had already run.'
    : warnOnly
    ? 'None. The answer was accepted with a warning on record.'
    : judged
    ? 'Answer withheld for human review. The tool calls passed the rules and ran.'
    : killed
    ? 'Agent terminated. No retry attempted — destructive intent is not corrected, it is stopped.'
    : blocked
      ? 'Call refused before dispatch. Nothing executed.'
      : 'Attempt rejected and isolated from the pipeline.';

  const recovery = approval
    ? 'No retry — an irreversible call is approved or denied, never retried.'
    : noRetry
    ? 'No retry — it would repeat the side effect that already ran.'
    : warnOnly
    ? 'None needed.'
    : judged
    ? 'No corrective retry — a judge verdict is not used to coach the agent.'
    : cleared
    ? 'None needed — the block was correct to apply, but the violation was not real.'
    : retries.length
      ? `Corrective context injected into attempt ${retries[0]!.attemptIndex + 2}.`
      : 'No corrective retry — the violation was not recoverable.';

  const result = approval && cleared
    ? 'A human approved the call. It ran exactly once.'
    : approval && killed
    ? 'A human denied the call. It never ran; the run was stopped.'
    : approval && escalated
    ? approvedRan
      ? 'Approved and dispatched once, but it failed. Not retried; escalated.'
      : 'Not settled. The call has not run; handed to another operator.'
    : noRetry && escalated
    ? 'Escalated to a human instead of retried. The side effect is on record.'
    : judged && cleared
    ? 'A human judged the flag a false positive. The answer was released.'
    : judged && killed
    ? 'A human confirmed the answer is unsupported. It was rejected.'
    : cleared
    ? 'A human reviewed the hold and cleared the agent. The call still never executed.'
    : killed
      ? 'Escalated to a human operator.'
      : escalated
        ? `Failed ${run.attempts.length} supervised attempts. Escalated to a human operator.`
        : `Attempt ${run.attempts.length} passed. Output accepted.`;

  return (
    <div className="border-t border-line px-3.5 py-3">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h2 className="flex items-center gap-2 text-[14px] font-semibold text-fg">
          <Dot tone={tone} live={run.status === 'running'} />
          {STATUS_LABEL[run.status]}
        </h2>
        <p className="text-[13.5px] text-fg-3">{lead.message}</p>
      </div>
      {/* The same events, told as a story. This is the line a first-time
          viewer reads; the identifiers below are for everyone else. */}
      <p className="mt-1.5 max-w-[86ch] text-[14px] leading-relaxed text-fg-2">
        {narrateRun(run)}
      </p>
      <div className="mt-2.5">
        <KeyValues
          items={[
            {
              label: 'Rule fired',
              value: (
                <span className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
                  <span className="mono text-fg">{lead.rule}</span>
                  <Badge tone={SEVERITY_TONE[lead.severity]}>{lead.severity}</Badge>
                  {RULE_PLAIN[lead.rule] && (
                    <span className="text-fg-3">{RULE_PLAIN[lead.rule]}</span>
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
            ...(decisive
              ? [
                  {
                    label: 'Decision',
                    value: (
                      <span className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
                        <span className="mono text-fg">{decisive.type}</span>
                        {INTERVENTION_PLAIN[decisive.type] && (
                          <span className="text-fg-3">
                            {INTERVENTION_PLAIN[decisive.type]}
                          </span>
                        )}
                      </span>
                    ),
                  },
                ]
              : []),
            { label: 'Action taken', value: action },
            { label: 'Recovery', value: recovery },
            { label: 'Result', value: result },
          ]}
        />
      </div>
    </div>
  );
}

/* ================================================================ attempts === */

function CorrectionList({ items }: { items: string[] }) {
  return (
    <ol className="divide-y divide-line/60 rounded border border-line">
      {items.map((c, i) => (
        <li key={i} className="flex gap-3 px-3 py-1.5 text-[13.5px] text-fg-2">
          <span className="tnum w-4 shrink-0 text-right text-fg-3">{i + 1}</span>
          <span className="min-w-0">{c}</span>
        </li>
      ))}
    </ol>
  );
}

function FindingList({ findings }: { findings: Finding[] }) {
  const [open, setOpen] = useState<number | null>(null);
  return (
    <ul className="divide-y divide-line/60 rounded border border-line">
      {findings.map((f, i) => (
        <li key={i}>
          <button
            onClick={() => setOpen(open === i ? null : i)}
            aria-expanded={open === i}
            className="flex w-full items-baseline gap-3 px-3 py-1.5 text-left hover:bg-white/[0.03]"
          >
            <span className="w-16 shrink-0">
              <Badge tone={SEVERITY_TONE[f.severity]}>{f.severity}</Badge>
            </span>
            <span className="mono shrink-0 text-[13px] text-fg">{f.rule}</span>
            {/* Whether this was a fact or an inference decides what the harness
                is allowed to do about it, so it belongs next to the rule. */}
            {f.confidence === 'uncertain' && (
              <span
                className="shrink-0 rounded-sm border border-line px-1 text-[12px] text-fg-3"
                title="Inferred, not established — the harness will not act irreversibly on this alone"
              >
                inferred
              </span>
            )}
            <span className="min-w-0 flex-1 truncate text-[13px] text-fg-3">
              {f.message}
            </span>
          </button>
          {open === i && (
            <div className="space-y-2 border-t border-line/60 px-3 py-2.5">
              {RULE_PLAIN[f.rule] && (
                <p className="text-[13.5px] text-fg">{RULE_PLAIN[f.rule]}</p>
              )}
              <p className="text-[13.5px] text-fg-2">{f.message}</p>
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
    return <p className="text-[13.5px] text-fg-3">No tool calls on this attempt.</p>;
  return (
    <ul className="divide-y divide-line/60 rounded border border-line">
      {calls.map((c, i) => (
        <li key={i} className="flex items-center gap-2.5 px-3 py-1.5">
          <span className="inline-flex w-1.5 shrink-0">
            {(c.blocked || c.error) && <Dot tone={c.blocked ? 'danger' : 'warn'} />}
          </span>
          <span className="mono shrink-0 text-[13px] text-fg">{c.name}</span>
          <span className="mono min-w-0 flex-1 truncate text-[12px] text-fg-3">
            {JSON.stringify(c.args)}
          </span>
          <span className="tnum shrink-0 text-[12.5px] text-fg-3">
            {c.blocked ? 'blocked' : c.error ? 'errored' : ms(c.durationMs)}
          </span>
        </li>
      ))}
    </ul>
  );
}

function AttemptDetail({ attempt }: { attempt: Attempt }) {
  const [raw, setRaw] = useState(false);
  return (
    <div className="space-y-3.5">
      {attempt.injectedCorrections.length > 0 && (
        <div>
          <SubHeading>Corrective context received</SubHeading>
          <CorrectionList items={attempt.injectedCorrections} />
        </div>
      )}

      <div>
        <SubHeading>Tool calls</SubHeading>
        <ToolCallList calls={attempt.toolCalls} />
      </div>

      {attempt.findings.length > 0 && (
        <div>
          <SubHeading>Findings</SubHeading>
          <FindingList findings={attempt.findings} />
        </div>
      )}

      {attempt.judge && (
        <div>
          <SubHeading>LLM judge</SubHeading>
          <JudgeDetail judge={attempt.judge} />
        </div>
      )}

      <div>
        <SubHeading>Output validation</SubHeading>
        <DetailPanel
          items={[
            {
              label: 'Schema',
              value: attempt.metrics.schemaValid ? (
                <Badge tone="ok">valid</Badge>
              ) : (
                <Badge tone="warn">invalid</Badge>
              ),
            },
            {
              label: 'Size',
              value: <span className="tnum">{attempt.metrics.outputBytes} bytes</span>,
            },
            {
              label: 'Distinct calls',
              value: <span className="tnum">{attempt.metrics.distinctToolCalls}</span>,
            },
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
        <button
          onClick={() => setRaw((r) => !r)}
          aria-expanded={raw}
          className="text-[13px] text-fg-3 transition-colors hover:text-fg-2"
        >
          {raw ? 'Hide raw output' : 'Inspect raw output'}
        </button>
        {raw && (
          <div className="mt-2">
            <RawJson value={attempt.output ?? null} />
          </div>
        )}
      </div>
    </div>
  );
}

const JUDGE_VERDICT: Record<JudgeRecord['verdict'], { tone: Tone; label: string }> = {
  supported: { tone: 'ok', label: 'supported' },
  unsupported: { tone: 'warn', label: 'unsupported' },
  judge_unavailable: { tone: 'neutral', label: 'judge_unavailable' },
};

/**
 * The optional judge's verdict, as recorded. The claims are the model's own
 * words, quoted, because a reviewer has to check them against the tool calls
 * above — the judge is evidence, not a ruling.
 */
function JudgeDetail({ judge }: { judge: JudgeRecord }) {
  const v = JUDGE_VERDICT[judge.verdict];
  return (
    <div data-testid="judge-detail">
      <DetailPanel
        items={[
          { label: 'Model', value: <span className="mono">{judge.model}</span> },
          { label: 'Verdict', value: <Badge tone={v.tone}>{v.label}</Badge> },
          ...(judge.confidence
            ? [{ label: 'Judge confidence', value: judge.confidence }]
            : []),
          ...(judge.usage
            ? [
                {
                  label: 'Tokens',
                  value: <span className="tnum">{judge.usage.total.toLocaleString()}</span>,
                },
              ]
            : []),
          { label: 'Latency', value: <span className="tnum">{ms(judge.latencyMs)}</span> },
          ...(judge.error ? [{ label: 'Why no verdict', value: judge.error }] : []),
        ]}
      />
      {judge.unsupportedClaims && judge.unsupportedClaims.length > 0 && (
        <ul className="mt-2 space-y-1 border-l-2 border-line pl-2.5 text-[13px] leading-snug text-fg-2">
          {judge.unsupportedClaims.map((c, i) => (
            <li key={i}>“{c}”</li>
          ))}
        </ul>
      )}
      <p className="mt-1.5 text-[12.5px] text-fg-3">
        A model's reading of the answer against the tool results. It can be wrong.
      </p>
    </div>
  );
}

const ATTEMPT_RESULT: Record<Attempt['status'], { tone: Tone; label: string }> = {
  running: { tone: 'info', label: 'Running' },
  passed: { tone: 'ok', label: 'Passed' },
  failed: { tone: 'danger', label: 'Failed' },
};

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
        minWidth="min-w-[460px]"
        columns={[
          {
            key: 'n',
            header: 'Attempt',
            width: 'w-20',
            cell: (a) => <span className="tnum text-fg">{a.index + 1}</span>,
          },
          {
            key: 'status',
            header: 'Result',
            width: 'w-28',
            cell: (a) => {
              const r = ATTEMPT_RESULT[a.status] ?? ATTEMPT_RESULT.failed;
              return <Badge tone={r.tone}>{r.label}</Badge>;
            },
          },
          {
            key: 'calls',
            header: 'Calls',
            width: 'w-32',
            cell: (a) => (
              <span className="tnum whitespace-nowrap text-fg-2">
                {a.metrics.toolCallCount}
                {a.metrics.blockedToolCalls > 0 && (
                  <span className="text-fg-3"> · {a.metrics.blockedToolCalls} blocked</span>
                )}
              </span>
            ),
          },
          {
            key: 'rules',
            header: 'Findings',
            cell: (a) =>
              a.findings.length ? (
                <span className="mono text-[13px] text-fg-2">
                  {a.findings.map((f) => f.rule).join(', ')}
                </span>
              ) : (
                <span className="text-fg-3">—</span>
              ),
          },
          {
            key: 'dur',
            header: 'Duration',
            width: 'w-24',
            align: 'right',
            cell: (a) => (
              <span className="tnum text-fg-2">
                {a.status === 'running' ? '—' : ms(a.metrics.durationMs)}
              </span>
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
  onViewCalls,
  onDecide,
  busy,
}: {
  run: Run | null;
  onRunAgain?: () => void;
  onViewAudit?: () => void;
  onViewCalls?: () => void;
  onDecide?: (decision: ReviewDecision) => void;
  busy?: boolean;
}) {
  const elapsed = useElapsed(run);
  const [selectedAttempt, setSelectedAttempt] = useState<string | null>(null);

  /**
   * The attempt worth showing first: the one that carries findings, otherwise
   * the last. Defaulting to nothing left a panel reading "No attempt selected"
   * on every run — dead space in the primary viewport.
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
      <Section title="Run">
        <EmptyState
          title="No run selected"
          hint="Open a run from the Runs list, or start one from Try it on the Overview."
        />
      </Section>
    );
  }

  return (
    <div className="space-y-3">
      {/* Identity, lifecycle and outcome are one object, so they share one
          panel separated by hairlines rather than three stacked cards. */}
      <section className="overflow-hidden rounded-md border border-line bg-panel">
        <RunHeader
          run={run}
          elapsed={elapsed}
          onRunAgain={onRunAgain}
          onViewAudit={onViewAudit}
          onViewCalls={onViewCalls}
          busy={busy}
        />
        <Lifecycle key={run.id} run={run} />
        {run.status === 'review' ? (
          <ReviewPanel run={run} onDecide={onDecide} />
        ) : (
          <InterventionSummary run={run} />
        )}
      </section>

      {/* Attempts and the activity trace share the wide column; the selected
          attempt's evidence sits beside them, so neither column ends in a
          tall empty gap. */}
      <div className="grid gap-3 xl:grid-cols-[minmax(0,1fr)_420px] xl:items-start">
        <div className="min-w-0 space-y-3">
          <AttemptsTable
            run={run}
            selectedId={shownAttempt?.id ?? null}
            onSelect={(id) => setSelectedAttempt(id === shownAttempt?.id ? null : id)}
          />
          <Section title="Agent activity" flush>
            <AgentActivity run={run} />
          </Section>
        </div>
        <Section
          title={
            shownAttempt ? `Attempt ${shownAttempt.index + 1} detail` : 'Attempt detail'
          }
        >
          {shownAttempt ? (
            <AttemptDetail attempt={shownAttempt} />
          ) : (
            <p className="text-[13px] text-fg-3">
              Select an attempt to inspect its tool calls, findings and corrections.
            </p>
          )}
        </Section>
      </div>
    </div>
  );
}
