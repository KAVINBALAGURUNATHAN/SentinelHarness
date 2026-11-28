import { randomUUID } from 'node:crypto';
import { auditStore } from '../db.js';
import { bus } from '../events.js';
import { buildCorrections, detect } from './detector.js';
import { escalateToHuman } from './escalation.js';
import { getRuntimePolicy } from './policy.js';
import { judgeAnswer } from './judge.js';
import { createSandboxedToolRunner, isUpstreamFailure, runIsolated } from './sandbox.js';
import {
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
    if (isLastAttempt) {
      run.status = 'escalated';
      const esc = record(
        run,
        'escalate',
        'isolate',
        `Agent failed ${maxAttempts} supervised attempts — escalating to a human operator`,
        index,
        snapshot,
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

export function resolveReview(
  runId: string,
  decision: ReviewDecision,
  reviewer = 'operator',
  note?: string,
): Run | undefined {
  const run = runsInMemory.get(runId) ?? auditStore.getRun(runId);
  if (!run || run.status !== 'review') return undefined;

  const attemptIndex = Math.max(0, run.attempts.length - 1);
  // A hold raised by the LLM judge is about the answer, not a blocked call,
  // so the recorded wording must say so.
  const last = run.attempts[attemptIndex];
  const judgeHold = !!last?.findings.some((f) => f.rule === 'unsupported_claim');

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
