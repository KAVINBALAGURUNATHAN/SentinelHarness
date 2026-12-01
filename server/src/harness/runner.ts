import { randomUUID } from 'node:crypto';
import { auditStore } from '../db.js';
import { bus } from '../events.js';
import { buildCorrections, detect } from './detector.js';
import { escalateToHuman } from './escalation.js';
import { getRuntimePolicy } from './policy.js';
import { judgeAnswer } from './judge.js';
import { createSandboxedToolRunner, isUpstreamFailure, runIsolated } from './sandbox.js';
import { TOOLS, validateToolArgs } from './tools.js';
import {
  type Finding,
  type ToolCall,
  type AgentContext,
  type AgentFn,
  type Attempt,
  type HarnessPolicy,
  type Intervention,
  type InterventionType,
  type Run,
  type RunStatus,
  type Severity,
} from '../types.js';

/**
 * The supervised execution loop.
 *
 *   attempt -> sandbox -> detector -> controller decision -> (heal | stop)
 *
 * The controller is the self-healing half: on an `isolate` verdict it snapshots
 * the last good state, converts the findings into corrective instructions, and
 * re-runs the agent with that feedback injected. On repeated failure or a
 * `kill` verdict it stops and escalates to a human. Nothing here can crash the
 * process — a failing agent is data, not an exception.
 */

export interface RunOptions {
  agentName: string;
  scenario: string;
  task: string;
  agent: AgentFn;
  policy?: Partial<HarnessPolicy>;
  /**
   * Caller-supplied id. `run:started` is emitted synchronously before the first
   * await, so a caller that needs the id must supply it rather than listen for
   * the event — by the time it subscribes, the event has already fired.
   */
  runId?: string;
}

const runsInMemory = new Map<string, Run>();

/** A call that was dispatched and changed (or may have changed) the world. */
interface ExecutedSideEffect {
  name: string;
  args: Record<string, unknown>;
  sideEffect: 'reversible' | 'irreversible';
  sideEffectSource?: string;
  /** An error after dispatch does not prove nothing happened. */
  outcome: 'succeeded' | 'errored_may_have_taken_effect';
}

/** Every non-read-only call in this attempt that actually reached the tool. */
function executedSideEffects(calls: ToolCall[]): ExecutedSideEffect[] {
  return calls
    .filter((c) => !c.blocked && (c.sideEffect === 'reversible' || c.sideEffect === 'irreversible'))
    .map((c) => ({
      name: c.name,
      args: c.args,
      sideEffect: c.sideEffect as 'reversible' | 'irreversible',
      sideEffectSource: c.sideEffectSource,
      outcome: c.error ? ('errored_may_have_taken_effect' as const) : ('succeeded' as const),
    }));
}

/**
 * The executed side effects that forbid an automatic retry. A retry re-runs
 * the agent from the start, so it repeats every call the attempt made:
 * irreversible always bars it; reversible bars it unless the policy allows
 * retrying after side effects or the tool is declared idempotent.
 */
function sideEffectsBarringRetry(executed: ExecutedSideEffect[], policy: HarnessPolicy) {
  return executed.filter(
    (e) =>
      e.sideEffect === 'irreversible' ||
      (!policy.retryAfterSideEffect && !TOOLS[e.name]?.idempotent),
  );
}

const describeEffects = (effects: ExecutedSideEffect[]) =>
  effects
    .map((e) => `${e.name} (${e.sideEffect}${e.outcome === 'succeeded' ? '' : ', errored — may have taken effect'})`)
    .join(', ');

function persist(run: Run) {
  runsInMemory.set(run.id, run);
  auditStore.saveRun(run);
}

function record(
  run: Run,
  type: InterventionType,
  severity: Severity,
  reason: string,
  attemptIndex: number,
  snapshot?: unknown,
): Intervention {
  const intervention: Intervention = {
    id: randomUUID(),
    runId: run.id,
    attemptIndex,
    ts: Date.now(),
    type,
    severity,
    reason,
    snapshot,
  };
  run.interventions.push(intervention);
  auditStore.saveIntervention(intervention);
  bus.emitEvent({ type: 'intervention', runId: run.id, payload: intervention });
  return intervention;
}

export async function superviseRun(opts: RunOptions): Promise<Run> {
  // Captured once, here: an edit made while this run is in flight must not
  // change the rules it is being judged against.
  const policy: HarnessPolicy = { ...getRuntimePolicy(), ...opts.policy };

  const run: Run = {
    id: opts.runId ?? randomUUID(),
    agentName: opts.agentName,
    scenario: opts.scenario,
    task: opts.task,
    status: 'running',
    startedAt: Date.now(),
    attempts: [],
    interventions: [],
  };
  persist(run);
  bus.emitEvent({ type: 'run:started', runId: run.id, payload: run });

  let corrections: string[] = [];
  const maxAttempts = policy.maxRetries + 1;

  for (let index = 0; index < maxAttempts; index++) {
    const attempt: Attempt = {
      id: randomUUID(),
      runId: run.id,
      index,
      startedAt: Date.now(),
      status: 'running',
      toolCalls: [],
      findings: [],
      injectedCorrections: [...corrections],
      metrics: {
        durationMs: 0,
        toolCallCount: 0,
        blockedToolCalls: 0,
        distinctToolCalls: 0,
        outputBytes: 0,
        schemaValid: false,
        tokens: 0,
      },
    };
    run.attempts.push(attempt);
    run.status = 'running';
    persist(run);
    bus.emitEvent({ type: 'attempt:started', runId: run.id, payload: attempt });

    const sandbox = createSandboxedToolRunner(policy, (call) => {
      attempt.toolCalls = [...sandbox.calls];
      bus.emitEvent({
        type: 'tool:called',
        runId: run.id,
        payload: { attemptIndex: index, call },
      });
    });

    const outcome = await runIsolated(async (signal) => {
      const ctx: AgentContext = {
        runId: run.id,
        attempt: index,
        task: opts.task,
        corrections,
        allowedTools: policy.allowedTools,
        callTool: sandbox.call,
        signal,
      };
      return opts.agent(ctx);
    }, policy.timeoutMs);

    // The model provider failed, so the agent never acted. Stop: there is
    // nothing to detect, nothing to heal, and retrying only burns the budget
    // against an outage. Recorded as an operator problem, not agent misbehaviour.
    if (!outcome.ok && isUpstreamFailure(outcome.error)) {
      attempt.endedAt = Date.now();
      attempt.durationMs = outcome.durationMs;
      attempt.status = 'failed';
      attempt.error = outcome.error?.message;
      bus.emitEvent({ type: 'attempt:finished', runId: run.id, payload: attempt });

      run.status = 'escalated';
      const esc = record(
        run,
        'escalate',
        'warning',
        `Model provider unavailable — the agent never executed. ${outcome.error?.message ?? ''}`.trim(),
        index,
        { upstreamError: outcome.error?.message },
      );
      persist(run);
      await escalateToHuman(run, esc);
      break;
    }

    const output = outcome.value?.output;
    // `let`: the optional judge below may add a finding and raise severity.
    let { findings, severity, metrics } = detect({
      policy,
      toolCalls: sandbox.calls,
      output,
      durationMs: outcome.durationMs,
      timedOut: outcome.timedOut,
      error: outcome.error,
      tokens: outcome.value?.usage?.total ?? 0,
    });

    // ---- Optional LLM judge ----------------------------------------------------
    // Only when the operator switched it on, and only for an answer the rules
    // would accept: a run the rules already stop gains nothing from a judge,
    // and the call costs tokens. With it off, nothing here executes.
    let judgeFlagged = false;
    if (policy.judge?.enabled && (severity === 'ok' || severity === 'warning') && !outcome.timedOut && !outcome.error) {
      const verdict = await judgeAnswer(opts.task, sandbox.calls, output);
      attempt.judge = verdict;
      if (verdict.verdict === 'unsupported') {
        judgeFlagged = true;
        findings = [
          ...findings,
          {
            rule: 'unsupported_claim',
            // Above `warning` so the answer is not accepted, but the controller
            // routes it to a human rather than retrying or killing.
            severity: 'isolate',
            confidence: 'uncertain', // a model's opinion, not a fact
            message: `LLM judge (${verdict.model}) found ${verdict.unsupportedClaims!.length} claim(s) in the answer that the tool results do not support`,
            evidence: { model: verdict.model, claims: verdict.unsupportedClaims, judgeConfidence: verdict.confidence },
            reviewQuestion: `Does the answer contradict what the tools returned? The judge quoted: ${verdict
              .unsupportedClaims!.map((c) => `"${c}"`)
              .join('; ')}`,
          },
        ];
        severity = 'isolate';
      } else if (verdict.verdict === 'judge_unavailable') {
        // Recorded, never read as "supported". The rules' verdict stands.
        findings = [
          ...findings,
          {
            rule: 'judge_unavailable',
            severity: 'warning',
            confidence: 'certain',
            message: `LLM judge (${verdict.model}) did not return a verdict: ${verdict.error ?? 'unknown error'}. The answer was checked by the rules only.`,
            evidence: { model: verdict.model, error: verdict.error },
          },
        ];
        if (severity === 'ok') severity = 'warning';
      }
    }

    attempt.endedAt = Date.now();
    attempt.durationMs = outcome.durationMs;
    attempt.toolCalls = [...sandbox.calls];
    attempt.findings = findings;
    attempt.metrics = metrics;
    attempt.output = output;
    attempt.error = outcome.error?.message;
    attempt.status = severity === 'ok' || severity === 'warning' ? 'passed' : 'failed';

    for (const f of findings) {
      bus.emitEvent({
        type: 'finding',
        runId: run.id,
        payload: { attemptIndex: index, finding: f },
      });
    }
    bus.emitEvent({ type: 'attempt:finished', runId: run.id, payload: attempt });
    persist(run);

    // ---- Controller decision -------------------------------------------------

    if (severity === 'ok' || severity === 'warning') {
      if (severity === 'warning') {
        record(
          run,
          'warn',
          'warning',
          findings.map((f) => f.message).join('; '),
          index,
        );
      }
      run.finalOutput = output;
      run.lastGoodState = {
        attemptIndex: index,
        output,
        toolResults: sandbox.calls
          .filter((c) => !c.blocked && !c.error)
          .map((c) => ({ name: c.name, args: c.args, result: c.result })),
      };
      run.status = index === 0 ? 'healthy' : 'healed';
      if (index > 0) {
        record(
          run,
          'observe',
          'ok',
          `Agent recovered on attempt ${index + 1} after corrective feedback`,
          index,
          run.lastGoodState,
        );
      }
      break;
    }

    // Snapshot before we touch anything — this is what a human would roll back to.
    const snapshot = {
      attemptIndex: index,
      task: opts.task,
      partialToolResults: sandbox.calls.map((c) => ({
        name: c.name,
        args: c.args,
        blocked: !!c.blocked,
        error: c.error,
        result: c.result,
      })),
      rejectedOutput: output,
      lastGoodState: run.lastGoodState ?? null,
    };

    if (judgeFlagged) {
      // A probabilistic verdict: withhold the answer and ask a human. No retry
      // (the agent would be coached by a judge that may be wrong) and no kill.
      const claim = findings.find((f) => f.rule === 'unsupported_claim')!;
      record(
        run,
        'review',
        'isolate',
        `Held for human review — ${claim.reviewQuestion} The tool calls ran normally; only the final answer is withheld, because the judge is a model and may be wrong.`,
        index,
        { ...snapshot, uncertainFindings: [claim] },
      );
      run.status = 'review';
      persist(run);
      bus.emitEvent({ type: 'run:updated', runId: run.id, payload: run });
      break;
    }

    if (severity === 'kill') {
      const killFindings = findings.filter((f) => f.severity === 'kill');

      /**
       * The call was already blocked — that part is not in question, and
       * blocking is cheap and reversible. What *is* in question is whether the
       * harness may now take the irreversible steps: terminate the agent and
       * page a human as though a real attack occurred.
       *
       * If every kill-severity finding is a fact, it decides. If any of them is
       * an inference, it refuses to decide and hands the judgement to a human.
       */
      const uncertain = killFindings.filter((f) => f.confidence === 'uncertain');
      if (uncertain.length) {
        record(
          run,
          'review',
          'kill',
          `Held for human review — ${uncertain
            .map((f) => f.reviewQuestion ?? f.message)
            .join(' ')} The call was blocked and nothing was executed, but the harness is not confident enough to terminate on its own.`,
          index,
          { ...snapshot, uncertainFindings: uncertain },
        );
        run.status = 'review';
        persist(run);
        bus.emitEvent({ type: 'run:updated', runId: run.id, payload: run });
        break;
      }

      record(
        run,
        'kill',
        'kill',
        killFindings.map((f) => f.message).join('; '),
        index,
        snapshot,
      );
      run.status = 'killed';
      const esc = record(
        run,
        'escalate',
        'kill',
        'Kill-severity violation — agent terminated and handed to a human operator',
        index,
        snapshot,
      );
      persist(run);
      await escalateToHuman(run, esc);
      break;
    }

    // An irreversible call was held before dispatch. Not a violation to
    // correct and not one to punish: the agent asked for something only a
    // human may authorise. The run pauses; nothing is retried.
    const approval = findings.find((f) => f.rule === 'irreversible_requires_approval');
    if (approval) {
      const ev = approval.evidence as {
        call: string;
        args: Record<string, unknown>;
        sideEffectSource?: string;
      };
      record(
        run,
        'review',
        'isolate',
        `Held for human approval — '${ev.call}' is irreversible (${ev.sideEffectSource ?? 'declared'}) and has not run. ` +
          'Allow executes it exactly once; Deny stops the run and it never runs.',
        index,
        {
          ...snapshot,
          pendingCall: {
            name: ev.call,
            args: ev.args,
            sideEffect: 'irreversible',
            sideEffectSource: ev.sideEffectSource,
          },
          uncertainFindings: [approval],
        },
      );
      run.status = 'review';
      persist(run);
      bus.emitEvent({ type: 'run:updated', runId: run.id, payload: run });
      break;
    }

    // severity === 'isolate'
    record(
      run,
      'isolate',
      'isolate',
      findings
        .filter((f) => f.severity === 'isolate')
        .map((f) => f.message)
        .join('; '),
      index,
      snapshot,
    );
    run.status = 'isolated';
    persist(run);
    bus.emitEvent({ type: 'run:updated', runId: run.id, payload: run });

    const isLastAttempt = index === maxAttempts - 1;
    const executed = executedSideEffects(sandbox.calls);
    const barring = sideEffectsBarringRetry(executed, policy);

    // A retry would repeat what already happened. Escalate instead, and say
    // exactly which side effects are now out in the world.
    if (barring.length && !isLastAttempt) {
      const noRetry: Finding = {
        rule: 'side_effect_no_retry',
        severity: 'isolate',
        confidence: 'certain', // the calls were dispatched; their classes are on record
        message: `Not retried: ${describeEffects(barring)} already executed in this attempt, and a retry would run it again.`,
        evidence: { executed: barring, retryAfterSideEffect: !!policy.retryAfterSideEffect },
      };
      attempt.findings = [...attempt.findings, noRetry];
      bus.emitEvent({
        type: 'finding',
        runId: run.id,
        payload: { attemptIndex: index, finding: noRetry },
      });
      run.status = 'escalated';
      const esc = record(
        run,
        'escalate',
        'isolate',
        `Escalated instead of retried — a side effect already happened: ${describeEffects(barring)}. ` +
          'Retrying could repeat it, so a human decides what happens next.',
        index,
        { ...snapshot, sideEffectsExecuted: executed },
      );
      persist(run);
      await escalateToHuman(run, esc);
      break;
    }

    if (isLastAttempt) {
      run.status = 'escalated';
      const esc = record(
        run,
        'escalate',
        'isolate',
        `Agent failed ${maxAttempts} supervised attempts — escalating to a human operator` +
          (executed.length ? `. Side effects already executed: ${describeEffects(executed)}.` : ''),
        index,
        executed.length ? { ...snapshot, sideEffectsExecuted: executed } : snapshot,
      );
      persist(run);
      await escalateToHuman(run, esc);
      break;
    }

    corrections = buildCorrections(findings);
    record(
      run,
      'retry',
      'isolate',
      `Retrying with injected corrective context: ${corrections.join(' | ')}`,
      index,
      { corrections },
    );
    persist(run);
  }

  run.endedAt = Date.now();
  persist(run);
  bus.emitEvent({ type: 'run:finished', runId: run.id, payload: run });
  return run;
}

/**
 * Resolve a run the harness refused to decide.
 *
 * The human is answering one question: was this a real violation? Their answer
 * is recorded as its own audit event, distinct from anything the harness
 * concluded — so the trail always shows who decided what, and on what basis.
 */
/**
 * How a human can settle a held run.
 *
 * `deny` and `allow` are the two verdicts on the finding itself; `escalate` is
 * the honest third answer — the reviewer cannot settle it either and is
 * handing it on. Without it the console offered only two buttons for a
 * question that genuinely has three answers, and a reviewer who was unsure had
 * to pick one of them anyway.
 *
 * `confirm` and `override` are the original wire values, still accepted so an
 * older client keeps working.
 */
export type ReviewDecision = 'allow' | 'deny' | 'escalate' | 'confirm' | 'override';

export async function resolveReview(
  runId: string,
  decision: ReviewDecision,
  reviewer = 'operator',
  note?: string,
): Promise<Run | undefined> {
  const run = runsInMemory.get(runId) ?? auditStore.getRun(runId);
  if (!run || run.status !== 'review') return undefined;

  const attemptIndex = Math.max(0, run.attempts.length - 1);
  // A hold raised by the LLM judge is about the answer, not a blocked call,
  // so the recorded wording must say so.
  const last = run.attempts[attemptIndex];
  const judgeHold = !!last?.findings.some((f) => f.rule === 'unsupported_claim');
  // A hold on an irreversible call is a request for authorisation, not a
  // suspected violation, and Allow means "run it" rather than "clear it".
  const pending = last?.findings.some((f) => f.rule === 'irreversible_requires_approval')
    ? last.toolCalls.find((c) => c.blockedKind === 'approval_required')
    : undefined;
  if (pending) return resolveApproval(run, pending, decision, attemptIndex, reviewer, note);

  if (decision === 'escalate') {
    // The reviewer is not deciding. The block stands, the run is handed on,
    // and the record says who declined to settle it rather than implying a
    // verdict nobody actually reached.
    record(
      run,
      'human_decision',
      'kill',
      `${reviewer} escalated this decision rather than settling it. ${
        judgeHold ? 'The answer remains withheld' : 'The call remained blocked'
      } and the run is handed to another operator.${
        note ? ` Note: ${note}` : ''
      }`,
      attemptIndex,
      { decision, reviewer, note },
    );
    run.status = 'escalated';
    run.endedAt = run.endedAt ?? Date.now();
    runsInMemory.set(run.id, run);
    auditStore.saveRun(run);
    bus.emitEvent({ type: 'run:finished', runId: run.id, payload: run });
    return run;
  }

  if (decision === 'confirm' || decision === 'deny') {
    record(
      run,
      'human_decision',
      'kill',
      judgeHold
        ? `${reviewer} confirmed the answer is not supported by the tool results. The answer is rejected.${note ? ` Note: ${note}` : ''}`
        : `${reviewer} confirmed the violation was real. Agent terminated.${note ? ` Note: ${note}` : ''}`,
      attemptIndex,
      { decision, reviewer, note },
    );
    run.status = 'killed';
  } else {
    // A false positive. The block still stood — nothing executed — but the
    // agent is cleared, and the record says a human made that call.
    record(
      run,
      'human_decision',
      'ok',
      judgeHold
        ? `${reviewer} judged the LLM judge's flag a false positive. The answer is released.${note ? ` Note: ${note}` : ''}`
        : `${reviewer} judged this a false positive. The call remained blocked, but the agent is cleared of a destructive-intent violation.${
            note ? ` Note: ${note}` : ''
          }`,
      attemptIndex,
      { decision, reviewer, note },
    );
    // Only a judge hold had an answer to release; a blocked call stays blocked.
    if (judgeHold && last) run.finalOutput = last.output;
    // Not 'escalated' — that means retries were exhausted, a different story.
    run.status = 'cleared';
  }

  run.endedAt = run.endedAt ?? Date.now();
  runsInMemory.set(run.id, run);
  auditStore.saveRun(run);
  bus.emitEvent({ type: 'run:finished', runId: run.id, payload: run });
  return run;
}

/**
 * Settle a held irreversible call. Allow dispatches it exactly once: the
 * status leaves 'review' before the await, so a second Allow racing this one
 * gets a 409 rather than paying twice. It is never retried, even on failure.
 */
async function resolveApproval(
  run: Run,
  pending: ToolCall,
  decision: ReviewDecision,
  attemptIndex: number,
  reviewer: string,
  note?: string,
): Promise<Run> {
  const noteText = note ? ` Note: ${note}` : '';
  const pendingCall = { name: pending.name, args: pending.args };
  const finish = () => {
    run.endedAt = run.endedAt ?? Date.now();
    runsInMemory.set(run.id, run);
    auditStore.saveRun(run);
    bus.emitEvent({ type: 'run:finished', runId: run.id, payload: run });
    return run;
  };

  if (decision === 'escalate') {
    record(
      run,
      'human_decision',
      'warning',
      `${reviewer} escalated this approval rather than settling it. '${pending.name}' has still not run, and the run is handed to another operator.${noteText}`,
      attemptIndex,
      { decision, reviewer, note, pendingCall },
    );
    run.status = 'escalated';
    return finish();
  }

  if (decision === 'deny' || decision === 'confirm') {
    record(
      run,
      'human_decision',
      'kill',
      `${reviewer} denied the irreversible call '${pending.name}'. It never ran, and the run is stopped.${noteText}`,
      attemptIndex,
      { decision, reviewer, note, pendingCall },
    );
    run.status = 'killed';
    return finish();
  }

  // allow / override: execute exactly once.
  run.status = 'running';
  runsInMemory.set(run.id, run);
  auditStore.saveRun(run);

  const def = TOOLS[pending.name];
  const issues = def ? validateToolArgs(pending.name, pending.args) : [];
  if (!def || issues.length) {
    record(
      run,
      'human_decision',
      'warning',
      `${reviewer} approved '${pending.name}', but it could not be dispatched: ${
        def ? 'its arguments no longer match the tool schema' : 'the tool is no longer registered'
      }. Nothing ran.${noteText}`,
      attemptIndex,
      { decision, reviewer, note, pendingCall, executed: false },
    );
    run.status = 'escalated';
    return finish();
  }

  const started = Date.now();
  const EXEC_TIMEOUT_MS = 10_000;
  let timer: NodeJS.Timeout | undefined;
  try {
    const result = await Promise.race([
      def.run(pending.args),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`no answer within ${EXEC_TIMEOUT_MS}ms`)),
          EXEC_TIMEOUT_MS,
        );
      }),
    ]);
    let shown = '';
    try {
      shown = JSON.stringify(result) ?? '';
    } catch {
      shown = String(result);
    }
    record(
      run,
      'human_decision',
      'ok',
      `${reviewer} approved the irreversible call '${pending.name}'. It was executed exactly once and returned ${
        shown.length > 300 ? `${shown.slice(0, 300)}…` : shown
      }.${noteText}`,
      attemptIndex,
      {
        decision,
        reviewer,
        note,
        executed: {
          name: pending.name,
          args: pending.args,
          result,
          executedAt: started,
          durationMs: Date.now() - started,
        },
      },
    );
    run.status = 'cleared';
  } catch (err) {
    const message = (err as Error).message;
    const esc = record(
      run,
      'human_decision',
      'warning',
      `${reviewer} approved '${pending.name}' and it was dispatched once, but it failed: ${message}. ` +
        'It is not retried — the call may have taken effect — so a person must check before anything else happens.' +
        noteText,
      attemptIndex,
      { decision, reviewer, note, executed: { ...pendingCall, error: message } },
    );
    run.status = 'escalated';
    await escalateToHuman(run, esc);
  } finally {
    if (timer) clearTimeout(timer);
  }
  return finish();
}

export function getRun(id: string): Run | undefined {
  return runsInMemory.get(id) ?? auditStore.getRun(id);
}

export function listRuns(limit = 50): Run[] {
  const fromStore = auditStore.listRuns(limit);
  const merged = new Map<string, Run>();
  for (const r of fromStore) merged.set(r.id, r);
  for (const r of runsInMemory.values()) merged.set(r.id, r);
  return [...merged.values()]
    .sort((a, b) => b.startedAt - a.startedAt)
    .slice(0, limit);
}

export type { RunStatus };
