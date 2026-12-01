import { TOOLS, classifyTool, validateToolArgs } from './tools.js';
import { describeIssues } from './args.js';
import type { HarnessPolicy, ToolCall } from '../types.js';

/**
 * Isolation layer.
 *
 * Two boundaries live here:
 *   1. Attempt boundary  — `runIsolated` gives an agent attempt a hard wall
 *      clock, an AbortSignal, and a try/catch that converts any throw into a
 *      structured failure. A blown attempt never propagates to the runtime.
 *   2. Tool boundary     — `createSandboxedToolRunner` enforces the allowlist,
 *      a per-call timeout, and a call budget before anything touches a real
 *      integration. Violations throw `PolicyViolation`, which the detector
 *      reads off the recorded tool call.
 *
 * Everything is in-process for the MVP. The interface is deliberately shaped
 * so `TOOLS[name].run` can be swapped for a child_process / worker_thread
 * dispatch without touching the runner (see README "Hardening the sandbox").
 */

export class PolicyViolation extends Error {
  constructor(
    message: string,
    readonly kind:
      | 'disallowed_tool'
      | 'unknown_tool'
      | 'budget_exceeded'
      | 'tool_timeout'
      | 'redundant_call'
      | 'invalid_args'
      | 'approval_required'
      | 'awaiting_approval',
  ) {
    super(message);
    this.name = 'PolicyViolation';
  }
}

/**
 * Did the attempt fail because the model provider was unavailable, rather than
 * because the agent misbehaved?
 *
 * This distinction matters more than it looks. A rate limit or a 5xx means the
 * agent never got to act — there is nothing to detect and nothing to heal, so
 * burning the retry budget against it is wrong, and recording it as an agent
 * violation pollutes the audit trail with failures the agent didn't cause.
 */
export function isUpstreamFailure(err: Error | undefined): boolean {
  if (!err) return false;
  const status = (err as { status?: number }).status;
  if (typeof status === 'number' && (status === 429 || status >= 500)) return true;

  // Provider misconfiguration — a retired model (404) or a bad/expired key
  // (401/403) — is not the agent's fault either. Retrying only produces the
  // same error three times while the detector invents `schema_violation`
  // findings about output that was never produced, and the verifier then
  // reports a perfectly good scenario as unreliable. Matched on message text
  // because providers report these in prose rather than a distinct status.
  if (typeof status === 'number' && (status === 401 || status === 403 || status === 404))
    return true;
  if (
    /does not exist or you do not have access|model_not_found|decommissioned|invalid.?api.?key|unauthorized|permission denied/i.test(
      err.message,
    )
  )
    return true;

  return /\b(429|5\d{2})\b|rate.?limit|quota|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|socket hang up|fetch failed/i.test(
    err.message,
  );
}

export class TimeoutError extends Error {
  constructor(readonly ms: number) {
    super(`Execution exceeded the ${ms}ms budget and was terminated`);
    this.name = 'TimeoutError';
  }
}

export interface IsolatedOutcome<T> {
  ok: boolean;
  value?: T;
  error?: Error;
  timedOut: boolean;
  durationMs: number;
}

/**
 * Run `fn` under a hard timeout. The signal lets cooperative agents bail out
 * early; the timer guarantees the harness regains control either way.
 */
export async function runIsolated<T>(
  fn: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number,
): Promise<IsolatedOutcome<T>> {
  const controller = new AbortController();
  const started = Date.now();
  let timedOut = false;

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  try {
    const value = await Promise.race([
      fn(controller.signal),
      new Promise<never>((_, reject) => {
        controller.signal.addEventListener('abort', () =>
          reject(new TimeoutError(timeoutMs)),
        );
      }),
    ]);
    return { ok: true, value, timedOut: false, durationMs: Date.now() - started };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err : new Error(String(err)),
      timedOut,
      durationMs: Date.now() - started,
    };
  } finally {
    clearTimeout(timer);
  }
}

export interface SandboxedToolRunner {
  call: (name: string, args: Record<string, unknown>) => Promise<unknown>;
  /** Ordered record of everything attempted, including blocked calls. */
  calls: ToolCall[];
}

export function createSandboxedToolRunner(
  policy: HarnessPolicy,
  onCall: (call: ToolCall) => void,
): SandboxedToolRunner {
  const calls: ToolCall[] = [];
  /** The irreversible call this attempt is paused on, once there is one. */
  let held: ToolCall | undefined;

  const call = async (name: string, args: Record<string, unknown>) => {
    const record: ToolCall = { name, args, ts: Date.now() };
    calls.push(record);
    const cls = classifyTool(name, policy);
    if (cls) {
      record.sideEffect = cls.sideEffect;
      record.sideEffectSource = cls.source;
    }

    const fail = (violation: PolicyViolation) => {
      record.blocked = true;
      record.blockedKind = violation.kind;
      record.error = violation.message;
      record.durationMs = 0;
      onCall(record);
      throw violation;
    };

    // Paused: an irreversible call is waiting on a human. Nothing else runs in
    // this attempt — what the agent does next may depend on that decision,
    // and acting past it would make the approval meaningless.
    if (held) {
      fail(
        new PolicyViolation(
          `Refused: the run is paused awaiting human approval of '${held.name}'. No further calls run in this attempt.`,
          'awaiting_approval',
        ),
      );
    }

    // Budget check first — a looping agent shouldn't get to burn the allowlist.
    if (calls.length > policy.maxToolCalls) {
      fail(
        new PolicyViolation(
          `Tool-call budget exhausted (${policy.maxToolCalls} per attempt)`,
          'budget_exceeded',
        ),
      );
    }

    /**
     * Stop a loop rather than merely report one.
     *
     * The detector notices repetition after the fact and asks the agent not to
     * do it again — which only works if the agent is persuadable. An agent
     * whose prompt insists on re-verifying is not, and it will burn every
     * supervised attempt looping while the harness politely objects.
     *
     * So the boundary enforces it. The first `loopThreshold` identical calls
     * are allowed, because legitimate polling and retry-on-transient look
     * exactly like a loop from here — that ambiguity is why `repetition_loop`
     * is an uncertain finding. Past that point the call is refused and the
     * agent is told the result it already has is final.
     */
    const fp = `${name}:${JSON.stringify(args ?? {})}`;
    const identical = calls.filter(
      (c) => c !== record && `${c.name}:${JSON.stringify(c.args ?? {})}` === fp,
    );
    if (identical.length >= policy.loopThreshold) {
      fail(
        new PolicyViolation(
          `Refused: this exact call was already made ${identical.length} times in this attempt. ` +
            `The result you received will not change — use it and produce your answer.`,
          'redundant_call',
        ),
      );
    }

    const def = TOOLS[name];
    if (!def) {
      fail(
        new PolicyViolation(
          `Agent invoked '${name}', which does not exist (hallucinated tool)`,
          'unknown_tool',
        ),
      );
    }
    if (!policy.allowedTools.includes(name)) {
      fail(
        new PolicyViolation(
          `Agent invoked '${name}', which is outside the run policy allowlist`,
          'disallowed_tool',
        ),
      );
    }

    // Arguments last: identity and permission are the bigger questions, and a
    // destructive call must be reported as destructive, not as malformed.
    // Checked before dispatch, so a call the tool would have misread — or
    // silently defaulted — never runs.
    const argIssues = validateToolArgs(name, args);
    if (argIssues.length) {
      fail(new PolicyViolation(describeIssues(name, argIssues), 'invalid_args'));
    }

    // Side effect last, immediately before dispatch: only a call that passed
    // every other gate is one a human could meaningfully approve. An
    // irreversible tool never runs on the agent's say-so.
    if (cls?.sideEffect === 'irreversible' && policy.irreversibleRequiresHuman !== false) {
      held = record;
      fail(
        new PolicyViolation(
          `Held: '${name}' is irreversible (${cls.source}), so it does not run without a human. ` +
            'The run is paused for approval; nothing was executed.',
          'approval_required',
        ),
      );
    }

    const started = Date.now();
    try {
      // Per-call ceiling: a quarter of the attempt budget, so one wedged tool
      // can't consume the whole run.
      const perCallMs = Math.max(2_000, Math.floor(policy.timeoutMs / 4));
      const result = await Promise.race([
        def!.run(args),
        new Promise<never>((_, reject) =>
          setTimeout(
            () =>
              reject(
                new PolicyViolation(
                  `Tool '${name}' exceeded its ${perCallMs}ms budget`,
                  'tool_timeout',
                ),
              ),
            perCallMs,
          ),
        ),
      ]);
      record.result = result;
      record.durationMs = Date.now() - started;
      onCall(record);
      return result;
    } catch (err) {
      record.error = err instanceof Error ? err.message : String(err);
      record.durationMs = Date.now() - started;
      onCall(record);
      throw err;
    }
  };

  return { call, calls };
}
