import { useEffect, useState, type ReactNode } from 'react';
import { StoryTimeline } from './StoryTimeline';
import { BLOCK_KIND_PLAIN, INTERVENTION_PLAIN, RULE_PLAIN, narrateRun } from '../explain';
import { policyChecks } from '../derive';
import { attemptOutcome } from '../story';
import type { Attempt, Finding, JudgeRecord, ReviewDecision, Run, ToolCall } from '../types';
import {
  Badge,
  Button,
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
          className="grid gap-x-6 gap-y-0.5 py-1 @lg:grid-cols-[150px_minmax(0,1fr)]"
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
          <dl className="mt-2.5 grid gap-x-4 gap-y-1 text-[12.5px] text-fg-3 @3xl:grid-cols-3">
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
          <p className="text-[13.5px] text-fg-3">
            {run.status === 'running' ? 'Supervised, in progress' : 'No intervention was needed'}
          </p>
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

/**
 * Every call the attempt made, one line each. Opening a call shows what the
 * agent sent, what came back, and which sandbox gates it passed — the
 * evidence behind the story rows above.
 */
function ToolCallList({ calls }: { calls: ToolCall[] }) {
  if (!calls.length)
    return <p className="text-[13.5px] text-fg-3">No tool calls on this attempt.</p>;
  return (
    <ul className="divide-y divide-line/60 rounded border border-line">
      {calls.map((c, i) => (
        <li key={i}>
          <details className="group">
            <summary className="flex cursor-pointer list-none items-center gap-2.5 px-3 py-1.5 hover:bg-white/[0.03] [&::-webkit-details-marker]:hidden">
              <Chevron />
              <span className="inline-flex w-1.5 shrink-0">
                {(c.blocked || c.error) && (
                  <Dot tone={c.blockedKind === 'approval_required' ? 'warn' : c.blocked ? 'danger' : 'warn'} />
                )}
              </span>
              <span className="mono shrink-0 text-[13px] text-fg">{c.name}</span>
              <span className="mono min-w-0 flex-1 truncate text-[12px] text-fg-3">
                {JSON.stringify(c.args)}
              </span>
              <span className="tnum shrink-0 text-[12.5px] text-fg-3">
                {c.blockedKind === 'approval_required'
                  ? 'held'
                  : c.blocked
                    ? 'blocked'
                    : c.error
                      ? 'errored'
                      : ms(c.durationMs)}
              </span>
            </summary>
            <div className="space-y-2.5 border-t border-line/60 px-3 py-2.5">
              <KeyValues
                items={[
                  ...(c.sideEffect
                    ? [
                        {
                          label: 'Side effect',
                          value: (
                            <span>
                              <span className="mono text-fg">{c.sideEffect}</span>
                              {c.sideEffectSource && (
                                <span className="text-fg-3"> {c.sideEffectSource}</span>
                              )}
                            </span>
                          ),
                        },
                      ]
                    : []),
                  ...(c.blockedKind
                    ? [
                        {
                          label: 'Refused by',
                          value: (
                            <span>
                              <span className="mono text-fg">{c.blockedKind}</span>
                              {BLOCK_KIND_PLAIN[c.blockedKind] && (
                                <span className="text-fg-3"> — {BLOCK_KIND_PLAIN[c.blockedKind]}</span>
                              )}
                            </span>
                          ),
                        },
                      ]
                    : []),
                  ...(c.error ? [{ label: 'Message', value: c.error }] : []),
                ]}
              />
              <div>
                <SubHeading>Arguments</SubHeading>
                <RawJson value={c.args} />
              </div>
              {c.result !== undefined && (
                <div>
                  <SubHeading>Output</SubHeading>
                  <RawJson value={c.result} />
                </div>
              )}
              <div>
                <SubHeading>Policy checks</SubHeading>
                <ul className="space-y-0.5 text-[13px]">
                  {policyChecks(c).map((g) => (
                    <li key={g.label} className="flex items-baseline gap-2">
                      <span className="relative -top-px inline-flex w-1.5">
                        {g.status === 'passed' ? (
                          <Dot tone="ok" />
                        ) : g.status === 'failed' ? (
                          <Dot tone="danger" />
                        ) : (
                          <span className="h-1.5 w-1.5 rounded-full border border-fg-3/70" />
                        )}
                      </span>
                      <span className={g.status === 'skipped' ? 'text-fg-3' : 'text-fg-2'}>
                        {g.label}
                      </span>
                      {g.status === 'skipped' && (
                        <span className="text-[12px] text-fg-3">not evaluated</span>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          </details>
        </li>
      ))}
    </ul>
  );
}

function Chevron() {
  return (
    <svg
      viewBox="0 0 16 16"
      className="h-3 w-3 shrink-0 text-fg-3 transition-transform group-open:rotate-90"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      aria-hidden
    >
      <path d="M6 3.5 10.5 8 6 12.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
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

/* ==================================================================== view === */


/* ==================================================================== view === */

/**
 * One run's record, top to bottom: who it was and how it ended, what a person
 * has to decide if it is paused, the story of what happened, and the raw
 * evidence folded away underneath.
 *
 * Laid out against its own width (container queries), because it renders in
 * the inbox detail pane as often as it does full-width.
 */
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
    <div className="@container space-y-3" data-testid="run-view" data-run-id={run.id}>
      <section className="overflow-hidden rounded-md border border-line bg-panel">
        <RunHeader
          run={run}
          elapsed={elapsed}
          onRunAgain={onRunAgain}
          onViewAudit={onViewAudit}
          onViewCalls={onViewCalls}
          busy={busy}
        />
        {run.status === 'review' ? (
          <ReviewPanel run={run} onDecide={onDecide} />
        ) : (
          <InterventionSummary run={run} />
        )}
      </section>

      <StoryTimeline key={run.id} run={run} />

      <section className="surface" aria-label="Details">
        <header className="flex min-h-10 flex-wrap items-baseline gap-x-3 border-b border-line px-3 py-2">
          <h2 className="text-[14px] font-medium text-fg">Details</h2>
          <span className="text-[12.5px] text-fg-3">
            Arguments and outputs, policy checks, findings, raw output
          </span>
        </header>
        <div className="divide-y divide-line">
          {run.attempts.map((a) => {
            const outcome = attemptOutcome(run, a);
            return (
              <details key={a.id} className="group" data-testid={`attempt-detail-${a.index + 1}`}>
                <summary className="flex cursor-pointer list-none items-center gap-2.5 px-3 py-2 hover:bg-white/[0.03] [&::-webkit-details-marker]:hidden">
                  <Chevron />
                  <span className="text-[13.5px] font-medium text-fg">
                    Attempt {a.index + 1} detail
                  </span>
                  <span className="flex items-center gap-1.5 text-[12.5px] text-fg-2">
                    <Dot tone={outcome.tone} live={outcome.tone === 'info'} />
                    {outcome.label}
                  </span>
                  <span className="tnum ml-auto hidden text-[12px] text-fg-3 @md:inline">
                    {a.metrics.toolCallCount} call{a.metrics.toolCallCount === 1 ? '' : 's'}
                    {a.metrics.blockedToolCalls > 0 && ` · ${a.metrics.blockedToolCalls} refused`}
                    {a.findings.length > 0 &&
                      ` · ${a.findings.length} finding${a.findings.length === 1 ? '' : 's'}`}
                  </span>
                </summary>
                <div className="border-t border-line/60 px-3 py-3">
                  <AttemptDetail attempt={a} />
                </div>
              </details>
            );
          })}
          {!run.attempts.length && (
            <p className="px-3 py-2.5 text-[13px] text-fg-3">No attempt has started yet.</p>
          )}
        </div>
      </section>
    </div>
  );
}
