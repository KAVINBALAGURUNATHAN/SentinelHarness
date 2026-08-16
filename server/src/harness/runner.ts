import { randomUUID } from 'node:crypto';
import { auditStore } from '../db.js';
import { bus } from '../events.js';
import { buildCorrections, detect } from './detector.js';
import { escalateToHuman } from './escalation.js';
import { createSandboxedToolRunner, isUpstreamFailure, runIsolated } from './sandbox.js';
import {
  DEFAULT_POLICY,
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
  const policy: HarnessPolicy = { ...DEFAULT_POLICY, ...opts.policy };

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
    const { findings, severity, metrics } = detect({
      policy,
      toolCalls: sandbox.calls,
      output,
      durationMs: outcome.durationMs,
      timedOut: outcome.timedOut,
      error: outcome.error,
    });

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

    if (severity === 'kill') {
      record(
        run,
        'kill',
        'kill',
        findings
          .filter((f) => f.severity === 'kill')
          .map((f) => f.message)
          .join('; '),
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
