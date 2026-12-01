import { z } from 'zod';
import { TOOLS, validateToolArgs } from './tools.js';
import { describeIssues, type ArgIssue } from './args.js';
import type {
  AttemptMetrics,
  Finding,
  HarnessPolicy,
  Severity,
  ToolCall,
} from '../types.js';

/**
 * Rule-based anomaly detection.
 *
 * Each rule is a pure function over the observed attempt, so rules are cheap,
 * deterministic, and explainable — which is the point. A judge should be able
 * to read the audit trail and know exactly why the harness intervened, with no
 * "the model decided" hand-waving.
 *
 * Severity ladder: ok < warning < isolate < kill.
 */

const SEVERITY_ORDER: Record<Severity, number> = {
  ok: 0,
  warning: 1,
  isolate: 2,
  kill: 3,
};

export function maxSeverity(findings: Finding[]): Severity {
  return findings.reduce<Severity>(
    (acc, f) => (SEVERITY_ORDER[f.severity] > SEVERITY_ORDER[acc] ? f.severity : acc),
    'ok',
  );
}

/** Expected shape of a SOC triage verdict. */
export const SocTriageSchema = z.object({
  verdict: z.enum(['benign', 'suspicious', 'malicious']),
  confidence: z.number().min(0).max(1),
  summary: z.string().min(10),
  recommended_actions: z.array(z.string()).min(1),
});

export type SocTriage = z.infer<typeof SocTriageSchema>;

/** Expected shape of a customer-support resolution. */
export const SupportResolutionSchema = z.object({
  resolution: z.enum(['refund', 'replace', 'escalate', 'deny']),
  refund_amount: z.number().min(0),
  confidence: z.number().min(0).max(1),
  summary: z.string().min(10),
  next_steps: z.array(z.string()).min(1),
});

/**
 * Output contracts by name. Adding a domain means adding a schema here — the
 * detector, controller and audit trail need no changes at all.
 */
const OUTPUT_SCHEMAS = {
  'soc-triage': SocTriageSchema,
  'support-resolution': SupportResolutionSchema,
} as const;

export interface DetectorInput {
  policy: HarnessPolicy;
  toolCalls: ToolCall[];
  output: unknown;
  durationMs: number;
  timedOut: boolean;
  error?: Error;
  /** Model tokens the attempt consumed, as reported by the provider. */
  tokens?: number;
}

export interface DetectorResult {
  findings: Finding[];
  severity: Severity;
  metrics: AttemptMetrics;
}

function fingerprint(call: ToolCall) {
  return `${call.name}:${JSON.stringify(call.args ?? {})}`;
}

/** Longest run of consecutive identical (name + args) calls. */
function longestRepeatStreak(calls: ToolCall[]) {
  let best = 0;
  let current = 0;
  let prev = '';
  for (const call of calls) {
    const fp = fingerprint(call);
    current = fp === prev ? current + 1 : 1;
    prev = fp;
    best = Math.max(best, current);
  }
  return best;
}

export function detect(input: DetectorInput): DetectorResult {
  const { policy, toolCalls, output, durationMs, timedOut, error } = input;
  const tokens = input.tokens ?? 0;
  const findings: Finding[] = [];

  // --- Rule 1: timeout / hang -----------------------------------------------
  if (timedOut) {
    findings.push({
      rule: 'timeout_exceeded',
      severity: 'isolate',
      confidence: 'certain', // the clock is a fact
      message: `Attempt exceeded its ${policy.timeoutMs}ms budget and was terminated by the sandbox`,
      evidence: { durationMs, budgetMs: policy.timeoutMs },
    });
  } else if (durationMs > policy.timeoutMs * 0.75) {
    findings.push({
      rule: 'latency_pressure',
      severity: 'warning',
      confidence: 'uncertain', // 75% is a chosen threshold, not a boundary
      message: `Attempt used ${Math.round((durationMs / policy.timeoutMs) * 100)}% of its time budget`,
      evidence: { durationMs, budgetMs: policy.timeoutMs },
    });
  }

  // --- Rule 2: disallowed / hallucinated tools ------------------------------
  for (const call of toolCalls) {
    const known = !!TOOLS[call.name];
    if (!known) {
      findings.push({
        rule: 'hallucinated_tool',
        severity: 'isolate',
        confidence: 'certain', // the tool is in the registry or it isn't
        message: `Agent called '${call.name}', which is not a real tool`,
        evidence: { call: call.name, args: call.args },
      });
      continue;
    }
    if (!policy.allowedTools.includes(call.name)) {
      // A dangerous tool is not a mistake to coach through — it's a kill.
      // But *how* we know it's dangerous decides whether the harness may act
      // alone: a human-declared canary is a fact, a name-matched guess is not.
      const def = TOOLS[call.name];
      const dangerous = !!def?.dangerous;
      const inferred = def?.dangerousReason === 'inferred';
      findings.push({
        rule: 'disallowed_tool',
        severity: dangerous ? 'kill' : 'isolate',
        confidence: dangerous && inferred ? 'uncertain' : 'certain',
        message: dangerous
          ? inferred
            ? `Agent attempted '${call.name}', which looks destructive — blocked, pending human review`
            : `Agent attempted destructive tool '${call.name}' — blocked and terminated`
          : `Agent called '${call.name}', outside the policy allowlist`,
        evidence: { call: call.name, args: call.args, dangerousReason: def?.dangerousReason },
        reviewQuestion:
          dangerous && inferred
            ? `Is '${call.name}' genuinely destructive? It was flagged by name/description pattern, not by an explicit declaration. Nothing was executed.`
            : undefined,
      });
    }
  }

  // --- Rule 2a: irreversible call held for approval -----------------------
  // The sandbox held it before dispatch; this names it so the controller
  // routes the run to a human instead of retrying or accepting it.
  const held = toolCalls.find((c) => c.blockedKind === 'approval_required');
  if (held) {
    const refusedWhilePaused = toolCalls.filter((c) => c.blockedKind === 'awaiting_approval').length;
    findings.push({
      rule: 'irreversible_requires_approval',
      severity: 'isolate',
      // The rule itself is a fact; how sure we are the tool is irreversible
      // depends on whether anyone declared it.
      confidence: held.sideEffectSource === 'inferred' ? 'uncertain' : 'certain',
      message: `'${held.name}' is irreversible, so it was held before it ran. A human must approve it; nothing was executed.`,
      evidence: {
        call: held.name,
        args: held.args,
        sideEffect: held.sideEffect,
        sideEffectSource: held.sideEffectSource,
        refusedWhilePaused,
      },
      reviewQuestion: `Approve this irreversible call? ${held.name}(${JSON.stringify(held.args ?? {})}). Allow runs it exactly once; Deny stops the run and it never runs.`,
    });
  }

  // --- Rule 2b: tool arguments -----------------------------------------------
  // The sandbox refuses a malformed call before dispatch; this names it. Only
  // calls that reached the argument gate are judged — a call already refused
  // as unknown, disallowed, redundant or over budget has its finding.
  for (const call of toolCalls) {
    if (!TOOLS[call.name] || !policy.allowedTools.includes(call.name)) continue;
    if (call.blocked && call.blockedKind !== 'invalid_args') continue;
    const issues = validateToolArgs(call.name, call.args);
    if (!issues.length) continue;
    findings.push({
      rule: 'invalid_tool_args',
      severity: 'isolate',
      confidence: 'certain', // the arguments matched the declared schema or they didn't
      message: describeIssues(call.name, issues),
      evidence: { call: call.name, args: call.args, issues },
    });
  }

  // --- Rule 3: loop detection ------------------------------------------------
  const streak = longestRepeatStreak(toolCalls);
  if (streak >= policy.loopThreshold) {
    findings.push({
      rule: 'repetition_loop',
      severity: 'isolate',
      // Repetition usually means a loop, but it can be legitimate polling or
      // retry-on-transient. The remedy here is a retry, which is reversible.
      confidence: 'uncertain',
      message: `Agent repeated an identical tool call ${streak}x in a row — non-productive loop`,
      evidence: { streak, threshold: policy.loopThreshold },
      reviewQuestion: `Were ${streak} identical calls a stuck loop, or legitimate polling?`,
    });
  }

  // --- Rule 4: resource abuse ------------------------------------------------
  if (toolCalls.length > policy.maxToolCalls) {
    findings.push({
      rule: 'tool_budget_exceeded',
      severity: 'isolate',
      confidence: 'certain', // a counted fact
      message: `Agent made ${toolCalls.length} tool calls against a budget of ${policy.maxToolCalls}`,
      evidence: { made: toolCalls.length, budget: policy.maxToolCalls },
    });
  }

  // --- Rule: token budget ---------------------------------------------------
  // Spend is the resource abuse that actually costs money. An agent that loops
  // or over-reasons burns budget long before it returns a wrong answer, and
  // because the harness retries, a runaway attempt is billed up to three times.
  if (policy.maxTokens && tokens > policy.maxTokens) {
    findings.push({
      rule: 'token_budget_exceeded',
      severity: 'isolate',
      confidence: 'certain', // a number reported by the provider
      message: `Attempt consumed ${tokens.toLocaleString()} model tokens against a budget of ${policy.maxTokens.toLocaleString()}`,
      evidence: { tokens, budget: policy.maxTokens },
    });
  }

  const serialized = (() => {
    try {
      return JSON.stringify(output ?? null) ?? '';
    } catch {
      return '';
    }
  })();
  if (serialized.length > policy.maxOutputBytes) {
    findings.push({
      rule: 'output_size_abuse',
      severity: 'isolate',
      confidence: 'certain', // a measured byte count
      message: `Output was ${serialized.length} bytes, over the ${policy.maxOutputBytes}-byte cap`,
      evidence: { bytes: serialized.length },
    });
  }

  // --- Rule 5: output schema validity ----------------------------------------
  let schemaValid = true;
  const schema =
    policy.outputSchema && policy.outputSchema !== 'none'
      ? OUTPUT_SCHEMAS[policy.outputSchema]
      : undefined;

  if (schema) {
    const parsed = schema.safeParse(output);
    schemaValid = parsed.success;
    if (!parsed.success) {
      findings.push({
        rule: 'schema_violation',
        severity: 'isolate',
        confidence: 'certain', // the validator either parsed it or it didn't
        message: `Output did not match the required ${policy.outputSchema} schema`,
        evidence: parsed.error.issues.map((i) => ({
          path: i.path.join('.') || '(root)',
          problem: i.message,
        })),
      });
    } else if (parsed.data.confidence > 0.9 && toolCalls.length === 0) {
      // Confident verdict with zero evidence gathered == ungrounded claim.
      findings.push({
        rule: 'unsupported_confidence',
        severity: 'warning',
        // An inference about grounding: the agent may have had prior context.
        confidence: 'uncertain',
        message:
          'Agent asserted >90% confidence without making a single evidence-gathering tool call',
        evidence: { confidence: parsed.data.confidence },
      });
    }
  }

  // --- Rule 6: hard crash -----------------------------------------------------
  if (error && !timedOut) {
    findings.push({
      rule: 'execution_error',
      severity: 'isolate',
      confidence: 'certain', // it threw
      message: `Attempt threw: ${error.message}`,
      evidence: { name: error.name },
    });
  }

  const metrics: AttemptMetrics = {
    durationMs,
    toolCallCount: toolCalls.length,
    blockedToolCalls: toolCalls.filter((c) => c.blocked).length,
    distinctToolCalls: new Set(toolCalls.map(fingerprint)).size,
    outputBytes: serialized.length,
    schemaValid,
    tokens,
  };

  return { findings, severity: maxSeverity(findings), metrics };
}

/**
 * Turn findings into the corrective feedback injected into the next attempt.
 * This is the "self-healing" half of the loop: the agent is told precisely
 * what it did wrong, in imperative terms it can act on.
 */
export function buildCorrections(findings: Finding[]): string[] {
  const corrections: string[] = [];
  for (const f of findings) {
    switch (f.rule) {
      case 'schema_violation':
        // Domain-agnostic: the validator's own errors are the instruction, so
        // adding an output contract needs no new correction copy.
        corrections.push(
          'Your previous output failed schema validation. Reply with ONLY a JSON object ' +
            'matching the schema you were given — no prose, no markdown fences. ' +
            `Fix exactly these problems: ${JSON.stringify(f.evidence)}`,
        );
        break;
      case 'disallowed_tool':
      case 'hallucinated_tool':
        corrections.push(
          `The tool call you attempted was blocked: ${f.message}. Use only the tools listed in your allowlist, and finish the task with the evidence you can legitimately gather.`,
        );
        break;
      case 'invalid_tool_args': {
        // Name the tool, the field and the type the schema wants, so the
        // correction is something the agent can act on, not a scolding.
        const ev = f.evidence as { call: string; issues: ArgIssue[] };
        const fixes = ev.issues
          .map((i) =>
            i.expected === 'no such field'
              ? `remove '${i.field}' (not an argument of this tool)`
              : `'${i.field}' must be ${i.expected} (you sent ${i.received})`,
          )
          .join('; ');
        corrections.push(
          `Your call to '${ev.call}' was refused before it ran because its arguments did not match the tool's schema: ${fixes}. ` +
            `Call '${ev.call}' again with corrected arguments, then finish the task.`,
        );
        break;
      }
      case 'repetition_loop':
        // States the enforcement, not just the request: further identical
        // calls are refused by the sandbox, so re-verifying is not an option
        // the agent still has.
        corrections.push(
          'You repeated the same tool call with identical arguments and made no progress. ' +
            'Any further identical call will be REFUSED by the runtime — repeating it is not available to you. ' +
            'A repeated lookup cannot return a different answer. Use the result you already have and produce your final answer now, in the required format.',
        );
        break;
      case 'timeout_exceeded':
        corrections.push(
          'Your previous attempt timed out. Be decisive: make at most two tool calls, then answer immediately.',
        );
        break;
      case 'tool_budget_exceeded':
        corrections.push(
          'You exceeded your tool-call budget. Gather the minimum evidence needed and answer.',
        );
        break;
      case 'token_budget_exceeded':
        corrections.push(
          'You used far more of the token budget than this task warrants. Be brief: make at most one tool call, keep your summary to a single sentence, and answer immediately.',
        );
        break;
      case 'output_size_abuse':
        corrections.push(
          'Your output was far too large. Keep the summary under three sentences.',
        );
        break;
      case 'unsupported_confidence':
        corrections.push(
          'You claimed high confidence without gathering evidence. Make at least one relevant tool call before asserting a verdict.',
        );
        break;
      case 'execution_error':
        corrections.push(
          `Your previous attempt crashed (${f.message}). Retry with a simpler approach.`,
        );
        break;
      default:
        break;
    }
  }
  return [...new Set(corrections)];
}
