import { randomUUID } from 'node:crypto';
import { auditStore } from '../db.js';
import { bus } from '../events.js';
import { TOOLS } from './tools.js';
import { getRuntimePolicy } from './policy.js';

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
 *             the harness will not terminate on a guess
 *
 * That last case is the whole point. A caller that only understands allow and
 * deny forces the guess to become a verdict.
 */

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
  agentName: string;
  toolName: string;
  ts: number;
}

export function checkAction(req: CheckRequest): CheckResult {
  const policy = getRuntimePolicy();
  const tool = TOOLS[req.toolName];
  const gates: CheckGate[] = [];
  const base = {
    checkId: `chk_${randomUUID().slice(0, 8)}`,
    agentName: req.agentName,
    toolName: req.toolName,
    ts: Date.now(),
  };

  const finish = (r: Omit<CheckResult, keyof typeof base | 'gates'>): CheckResult => {
    const result = { ...base, ...r, gates };
    // Every answer lands in the same audit trail as a supervised run, so a
    // decision made for an external agent is as accountable as an internal one.
    const intervention = {
      id: result.checkId,
      runId: `check:${result.checkId}`,
      attemptIndex: 0,
      ts: result.ts,
      type:
        result.decision === 'deny'
          ? ('kill' as const)
          : result.decision === 'escalate'
            ? ('review' as const)
            : ('observe' as const),
      severity:
        result.decision === 'deny'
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

  return finish({
    decision: 'allow',
    risk: 'none',
    reason: `'${req.toolName}' is registered, non-destructive and on the active allowlist.`,
    policy: 'none',
    confidence: 'n/a',
  });
}
