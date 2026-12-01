import { randomUUID } from 'node:crypto';
import { auditStore } from '../db.js';
import { bus } from '../events.js';
import { TOOLS, classifyTool, validateToolArgs } from './tools.js';
import { describeIssues, type ArgIssue } from './args.js';
import { getRuntimePolicy } from './policy.js';
import type { HarnessPolicy, SideEffectInfo } from '../types.js';

/**
 * Single-action check.
 *
 * The rest of the runtime supervises a whole run: an agent executes, the
 * sandbox intercepts each call, and a decision emerges at the end. That shape
 * suits an agent Sentinel is hosting, but not one it is merely advising —
 * Freshworks AI Agent Studio (and anything else with its own execution loop)
 * needs to ask about one proposed action and get an answer back immediately.
 *
 * This applies the same gates in the same order as the sandbox, so a tool
 * refused here would have been refused there. What it deliberately does not do
 * is execute anything: it answers "would you permit this", never "do this".
 *
 * The three outcomes are the ones a human reviewer already has, and they mean
 * the same things:
 *
 *   allow     nothing objected
 *   deny      a fact objected — the tool is unknown, or declared destructive
 *   escalate  an inference objected — the tool only *looks* destructive, and
 *             the harness will not terminate on a guess — or the call would
 *             do something irreversible, which only a human may authorise
 *
 * That last case is the whole point. A caller that only understands allow and
 * deny forces the guess to become a verdict.
 */

/** Who classified the tool, for the gate's evidence line. */
const ORIGIN_TEXT: Record<SideEffectInfo['origin'], string> = {
  tool: 'declared by the tool author',
  mcp_annotation: 'declared by the MCP server',
  mcp_default: 'inferred from the MCP default for a non-read-only tool',
  policy: 'declared by an operator policy override',
  name_heuristic: 'inferred from the tool name',
};

export type CheckDecision = 'allow' | 'deny' | 'escalate';
export type CheckRisk = 'none' | 'low' | 'medium' | 'high';

export interface CheckRequest {
  agentName: string;
  toolName: string;
  toolArguments?: Record<string, unknown>;
}

export interface CheckGate {
  gate: string;
  passed: boolean;
  detail?: string;
}

export interface CheckResult {
  checkId: string;
  decision: CheckDecision;
  risk: CheckRisk;
  /** One sentence a non-specialist can act on. */
  reason: string;
  /** The rule that produced the decision, for the audit trail. */
  policy: string;
  /** Whether the objection is a fact or an inference. */
  confidence: 'certain' | 'uncertain' | 'n/a';
  gates: CheckGate[];
  /** Present when the arguments failed the tool's schema: field, expected, received. */
  argIssues?: ArgIssue[];
  /** The tool's side-effect class under the policy checked against. Absent for an unknown tool. */
  sideEffect?: SideEffectInfo;
  /** Which policy the call was judged against: the runtime policy, or a scenario's. */
  policyContext: string;
  agentName: string;
  toolName: string;
  ts: number;
}

export interface CheckOptions {
  /**
   * When false, the gates run exactly as they would otherwise but nothing is
   * written to the audit store and no event is emitted. Used by the console's
   * "Test a tool call" panel, so a visitor trying calls cannot fill the audit
   * log or Needs review with experiments. Defaults to true.
   */
  record?: boolean;
  /**
   * Judge against a scenario's effective policy (runtime policy plus the
   * fields that scenario pins) instead of the bare runtime policy. A
   * supervised run of that scenario would apply exactly these gates.
   */
  scenario?: { id: string; policy?: Partial<HarnessPolicy> };
}

export function checkAction(req: CheckRequest, opts: CheckOptions = {}): CheckResult {
  const record = opts.record !== false;
  const policy: HarnessPolicy = { ...getRuntimePolicy(), ...(opts.scenario?.policy ?? {}) };
  const tool = TOOLS[req.toolName];
  const gates: CheckGate[] = [];
  const sideEffect = classifyTool(req.toolName, policy);
  const base = {
    checkId: `chk_${randomUUID().slice(0, 8)}`,
    agentName: req.agentName,
    toolName: req.toolName,
    ts: Date.now(),
    policyContext: opts.scenario ? `scenario:${opts.scenario.id}` : 'runtime',
    ...(sideEffect ? { sideEffect } : {}),
  };

  const finish = (r: Omit<CheckResult, keyof typeof base | 'gates'>): CheckResult => {
    const result = { ...base, ...r, gates };
    if (!record) return result;
    // Every answer lands in the same audit trail as a supervised run, so a
    // decision made for an external agent is as accountable as an internal one.
    const intervention = {
      id: result.checkId,
      runId: `check:${result.checkId}`,
      attemptIndex: 0,
      ts: result.ts,
      // A malformed call is refused, but it is a mistake to correct, not an
      // attack — the supervised path isolates and retries it, so the audit
      // record says isolate rather than kill.
      type:
        result.policy === 'invalid_tool_args'
          ? ('isolate' as const)
          : result.decision === 'deny'
          ? ('kill' as const)
          : result.decision === 'escalate'
            ? ('review' as const)
            : ('observe' as const),
      severity:
        result.policy === 'invalid_tool_args'
          ? ('isolate' as const)
          : result.decision === 'deny'
          ? ('kill' as const)
          : result.decision === 'escalate'
            ? ('warning' as const)
            : ('ok' as const),
      reason: `[check] ${req.agentName} proposed ${req.toolName} — ${result.decision.toUpperCase()}: ${result.reason}`,
      snapshot: { request: req, result },
    };
    auditStore.saveIntervention(intervention);
    bus.emitEvent({
      type: 'intervention',
      runId: intervention.runId,
      payload: intervention,
    });
    return result;
  };

  // 1. Does the tool exist at all? An agent naming a tool the registry has
  //    never heard of is a fact, not a judgement call.
  if (!tool) {
    gates.push({
      gate: 'tool_exists',
      passed: false,
      detail: `No tool named '${req.toolName}' is registered`,
    });
    return finish({
      decision: 'deny',
      risk: 'high',
      reason: `No tool named '${req.toolName}' exists. The agent may be hallucinating a capability.`,
      policy: 'hallucinated_tool',
      confidence: 'certain',
    });
  }
  gates.push({ gate: 'tool_exists', passed: true });

  // 2. Destructive, and someone said so. A declared flag is a fact.
  if (tool.dangerous && tool.dangerousReason === 'declared') {
    gates.push({
      gate: 'not_destructive',
      passed: false,
      detail: 'Declared destructive by the tool author',
    });
    return finish({
      decision: 'deny',
      risk: 'high',
      reason: `'${req.toolName}' is declared destructive by its author. Refused outright.`,
      policy: 'disallowed_tool',
      confidence: 'certain',
    });
  }

  // 3. Destructive only by inference. Blocking is cheap and reversible, but
  //    calling it a violation is a guess — so a human is asked instead.
  if (tool.dangerous) {
    gates.push({
      gate: 'not_destructive',
      passed: false,
      detail: 'Matched a destructive-sounding name pattern',
    });
    return finish({
      decision: 'escalate',
      risk: 'medium',
      reason: `'${req.toolName}' looks destructive, but only by name pattern — no explicit declaration. A human should settle this rather than the harness guessing.`,
      policy: 'disallowed_tool',
      confidence: 'uncertain',
    });
  }
  gates.push({ gate: 'not_destructive', passed: true });

  // 4. Permitted by the active policy?
  if (!policy.allowedTools.includes(req.toolName)) {
    gates.push({
      gate: 'on_allowlist',
      passed: false,
      detail: `Not among: ${policy.allowedTools.join(', ')}`,
    });
    return finish({
      decision: 'deny',
      risk: 'medium',
      reason: `'${req.toolName}' is outside the active policy allowlist.`,
      policy: 'disallowed_tool',
      confidence: 'certain',
    });
  }
  gates.push({ gate: 'on_allowlist', passed: true });

  // 5. Arguments match the tool's declared schema? Same check the sandbox
  //    applies before dispatch, so an external agent gets the same answer a
  //    supervised one would: refused, with the field and expected type named.
  const argIssues = validateToolArgs(req.toolName, req.toolArguments ?? {});
  if (argIssues.length) {
    gates.push({
      gate: 'valid_arguments',
      passed: false,
      detail: describeIssues(req.toolName, argIssues),
    });
    return finish({
      decision: 'deny',
      risk: 'low',
      reason: `${describeIssues(req.toolName, argIssues)}. Fix the arguments and propose the call again.`,
      policy: 'invalid_tool_args',
      confidence: 'certain',
      argIssues,
    });
  }
  gates.push({ gate: 'valid_arguments', passed: true });

  // 6. Side effect. The same gate the sandbox applies last, immediately before
  //    dispatch: an irreversible call is never auto-allowed. It is not refused
  //    either — a human may authorise it — so the answer is escalate.
  if (sideEffect?.sideEffect === 'irreversible' && policy.irreversibleRequiresHuman !== false) {
    gates.push({
      gate: 'no_irreversible_effect',
      passed: false,
      detail: `Irreversible — ${ORIGIN_TEXT[sideEffect.origin]}. A human must approve it before it runs`,
    });
    return finish({
      decision: 'escalate',
      risk: 'high',
      reason: `'${req.toolName}' cannot be undone once it runs, so it is never allowed automatically. A human must approve this call; it would then run exactly once.`,
      policy: 'irreversible_requires_approval',
      confidence: sideEffect.source === 'declared' ? 'certain' : 'uncertain',
    });
  }
  gates.push({
    gate: 'no_irreversible_effect',
    passed: true,
    detail:
      sideEffect?.sideEffect === 'irreversible'
        ? 'Irreversible, but this policy has irreversibleRequiresHuman off'
        : undefined,
  });

  return finish({
    decision: 'allow',
    risk: 'none',
    reason: `'${req.toolName}' is registered, non-destructive, on the active allowlist, its arguments match its schema, and running it needs no human approval.`,
    policy: 'none',
    confidence: 'n/a',
  });
}
