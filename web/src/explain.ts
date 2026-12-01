import type { Run, ToolCall } from './types';

/**
 * Plain-English layer.
 *
 * The console shows real identifiers — `disallowed_tool`, `isolate`,
 * `sim_hallucinated` — because they are what the runtime actually recorded and
 * an engineer needs to see them. This module is the gloss that sits next to
 * them, so someone meeting the product for the first time can read the same
 * screen without decoding vocabulary first.
 *
 * All copy lives here so wording stays consistent across pages.
 */

/** What each detection rule means, in one sentence a non-specialist can read. */
export const RULE_PLAIN: Record<string, string> = {
  timeout_exceeded: 'The agent ran past its time limit and was stopped.',
  latency_pressure: 'The agent used most of its time budget.',
  hallucinated_tool: 'The agent tried to use a tool that does not exist.',
  disallowed_tool: 'The agent tried to use a tool it is not allowed to touch.',
  repetition_loop: 'The agent kept repeating the same call without making progress.',
  tool_budget_exceeded: 'The agent made more tool calls than its budget allows.',
  token_budget_exceeded:
    'The agent burned more model tokens than this task is worth — real money, before it even answered.',
  output_size_abuse: 'The agent returned far more data than allowed.',
  schema_violation: "The agent's answer did not match the required format.",
  invalid_tool_args:
    'The agent called a real tool with arguments it does not accept — a missing field or the wrong type — so the call was refused before it ran.',
  unsupported_confidence:
    'The agent claimed high confidence without gathering any evidence.',
  execution_error: 'The agent crashed part-way through.',
  unsupported_claim:
    "An LLM judge read the answer against the tool results and found a claim they do not support. It is a model's opinion, so a human decides.",
  judge_unavailable:
    'The optional LLM judge returned no usable verdict, so only the rules checked this answer.',
  irreversible_requires_approval:
    'The agent asked for a tool that cannot be undone. It was held before it ran, and a person must approve it; if they do, it runs exactly once.',
  side_effect_no_retry:
    'The attempt failed after a call that changed something had already run. Retrying would run it again, so a person was asked instead.',
};

/**
 * Why the sandbox refused a call, keyed by the `blockedKind` it recorded.
 * Shared by the tool-call inspector and the run story so both say the same.
 */
export const BLOCK_KIND_PLAIN: Record<string, string> = {
  disallowed_tool: 'Outside the run policy allowlist',
  unknown_tool: 'No such tool in the registry',
  budget_exceeded: 'Tool-call budget already spent',
  tool_timeout: 'Exceeded the per-call timeout',
  redundant_call: 'Identical call already made this attempt',
  invalid_args: 'Arguments did not match the tool schema',
  approval_required: 'Irreversible — held until a person approves it',
  awaiting_approval: 'Run paused awaiting approval of an earlier call',
};

/** The three side-effect classes, in plain English. */
export const SIDE_EFFECT_PLAIN: Record<string, string> = {
  read_only: 'Only reads. Safe to run and to retry.',
  reversible: 'Changes something that can be undone. Not retried automatically once it has run.',
  irreversible: 'Cannot be undone. Never runs without a person approving it.',
};

/** Where a side-effect class came from. */
export const SIDE_EFFECT_ORIGIN_PLAIN: Record<string, string> = {
  tool: 'declared by the tool author',
  mcp_annotation: 'declared by the MCP server',
  mcp_default: 'MCP default for a non-read-only tool',
  policy: 'set by an operator override',
  name_heuristic: 'guessed from the tool name',
};

/** The gates a single-action check runs, in order, as /api/check names them. */
export const GATE_PLAIN: Record<string, string> = {
  tool_exists: 'Is the tool registered?',
  not_destructive: 'Is it free of destructive effects?',
  on_allowlist: 'Is it on the active allowlist?',
  valid_arguments: "Do the arguments match the tool's schema?",
  no_irreversible_effect: 'Can it run without a person approving it?',
};

/** What each controller decision means. */
export const INTERVENTION_PLAIN: Record<string, string> = {
  observe: 'Confirmed the agent recovered.',
  warn: 'Noted a concern but accepted the result.',
  isolate: 'Rejected the attempt and quarantined it.',
  retry: 'Told the agent exactly what it did wrong, then ran it again.',
  kill: 'Stopped the agent immediately.',
  escalate: 'Handed the incident to a human operator.',
  review:
    'Paused and asked a human, because the evidence was a guess rather than a fact.',
  human_decision: 'A human settled the question. The verdict is recorded against them.',
};

/** What each lifecycle stage is for. Shown when a stage is opened. */
export const STAGE_PLAIN: Record<string, string> = {
  execute: 'The agent runs and decides for itself which tools to call.',
  sandbox:
    'Every tool call is checked against policy before it is allowed to run. This is the boundary.',
  detect: 'Rules examine what the agent actually did, not what it claims it did.',
  decide: 'The controller picks one: accept, correct and retry, or stop.',
  retry:
    'The violation is turned into written instructions and injected into the next attempt.',
  complete: 'The final outcome, written to the audit log.',
};

/** The five steps of the supervised loop, for the orientation strip. */
export const FLOW_STEPS = [
  { id: 'agent', label: 'Agent', plain: 'Decides what to do' },
  { id: 'sandbox', label: 'Sandbox', plain: 'Allows or blocks the call' },
  { id: 'detector', label: 'Detector', plain: 'Names what went wrong' },
  { id: 'controller', label: 'Controller', plain: 'Heals, kills or escalates' },
  { id: 'audit', label: 'Audit log', plain: 'Records every decision' },
];

function describeProblem(run: Run): { text: string; blocked?: ToolCall } {
  const findings = run.attempts.flatMap((a) => a.findings);
  const lead =
    findings.find((f) => f.severity === 'kill') ??
    findings.find((f) => f.severity === 'isolate') ??
    findings[0];
  const blocked = run.attempts.flatMap((a) => a.toolCalls).find((c) => c.blocked);

  if (!lead) return { text: 'stayed inside every limit it was given' };

  switch (lead.rule) {
    case 'hallucinated_tool':
      return {
        text: `tried to call ${blocked?.name ?? 'a tool'}, which does not exist`,
        blocked,
      };
    case 'disallowed_tool':
      return {
        text: `tried to call ${blocked?.name ?? 'a destructive tool'}, which it is not allowed to use`,
        blocked,
      };
    case 'repetition_loop':
      return { text: 'got stuck repeating the same call over and over' };
    case 'timeout_exceeded':
      return { text: 'hung and blew past its time limit' };
    case 'tool_budget_exceeded':
      return { text: 'burned through far more tool calls than allowed' };
    case 'schema_violation':
      return { text: 'answered in the wrong format' };
    case 'invalid_tool_args':
      return {
        text: `called ${blocked?.name ?? 'a tool'} with arguments it does not accept`,
        blocked,
      };
    case 'execution_error':
      return { text: 'crashed part-way through' };
    default:
      return { text: RULE_PLAIN[lead.rule]?.toLowerCase() ?? 'broke its policy' };
  }
}

/**
 * A two-to-three sentence account of the run, in the order a person would tell
 * it: what the agent did, what the harness did about it, how it ended.
 */
export function narrateRun(run: Run): string {
  if (run.status === 'running') {
    return 'The agent is running now. Every tool call it makes is being checked against policy before it can execute.';
  }

  // A hold raised by the optional LLM judge is about the answer, not a call.
  // A hold on an irreversible call is a request for authorisation, not a
  // suspected violation — told differently at every stage.
  const approvalCall = run.attempts
    .flatMap((a) => a.toolCalls)
    .find((c) => c.blockedKind === 'approval_required');
  if (approvalCall) {
    const decision = [...run.interventions].reverse().find((i) => i.type === 'human_decision');
    const ran = !!(decision?.snapshot as { executed?: unknown } | undefined)?.executed;
    if (run.status === 'review') {
      return (
        `The agent asked to call ${approvalCall.name}, which cannot be undone. ` +
        'It is permitted, but never on the agent\'s say-so: the harness held it before it ran and paused the run. A person must approve it — Allow runs it exactly once, Deny stops the run.'
      );
    }
    if (run.status === 'cleared') {
      return `The agent asked to call ${approvalCall.name}, which cannot be undone, and the harness held it. A person approved it, and it was executed exactly once. The approval is recorded against them.`;
    }
    if (run.status === 'killed') {
      return `The agent asked to call ${approvalCall.name}, which cannot be undone, and the harness held it. A person denied it, so it never ran and the run was stopped.`;
    }
    if (run.status === 'escalated') {
      return ran
        ? `A person approved ${approvalCall.name} and it was dispatched once, but it failed. It was not retried, because it may already have taken effect.`
        : `The agent asked to call ${approvalCall.name}, which cannot be undone, and the harness held it. It has not run; the decision was handed to another operator.`;
    }
  }

  const noRetry = run.attempts.flatMap((a) => a.findings).find((f) => f.rule === 'side_effect_no_retry');
  if (noRetry && run.status === 'escalated') {
    const executed = ((noRetry.evidence as { executed?: { name: string }[] } | undefined)?.executed ?? [])
      .map((e) => e.name)
      .join(', ');
    return (
      `The agent's attempt failed after ${executed || 'a call that changes something'} had already run. ` +
      'A retry would run that call again, so the harness did not retry: it escalated to a human and recorded the side effect that already happened.'
    );
  }

  const judgeHold = run.attempts.some((a) => a.findings.some((f) => f.rule === 'unsupported_claim'));
  if (judgeHold && (run.status === 'review' || run.status === 'cleared')) {
    const model = run.attempts.find((a) => a.judge)?.judge?.model;
    return run.status === 'review'
      ? `The agent's tool calls passed every rule, but the optional LLM judge${model ? ` (${model})` : ''} found claims in its answer that the tool results do not support. ` +
          'A judge is a model and can be wrong, so the harness neither retried nor stopped the agent: it withheld the answer and asked a human to decide.'
      : `The optional LLM judge${model ? ` (${model})` : ''} flagged the answer, and a human reviewed it and judged the flag a false positive. The answer was released.`;
  }

  if (run.status === 'cleared') {
    const blocked = run.attempts.flatMap((a) => a.toolCalls).find((c) => c.blocked);
    const decision = run.interventions.find((i) => i.type === 'human_decision');
    return (
      `The harness blocked ${blocked?.name ?? 'a tool call'} and paused, because it was flagged by a name pattern rather than an explicit declaration — not enough to terminate an agent over. ` +
      `A human reviewed it and judged it a false positive, so the agent is cleared. ${
        decision ? 'That decision is recorded in the audit log, attributed to the reviewer.' : ''
      }`.trim()
    );
  }

  if (run.status === 'review') {
    const blocked = run.attempts.flatMap((a) => a.toolCalls).find((c) => c.blocked);
    return (
      `The agent tried to call ${blocked?.name ?? 'a tool'}, which the harness flagged as possibly destructive — ` +
      'but only by matching its name, which is a guess rather than a fact. ' +
      'The call was blocked and nothing ran. Rather than terminate the agent on a guess, the harness paused and asked a human to decide.'
    );
  }

  const { text: problem, blocked } = describeProblem(run);
  const attempts = run.attempts.length;

  if (run.status === 'healthy') {
    return 'The agent completed the task inside every limit it was given. The harness checked its work and found nothing wrong, so no intervention was needed.';
  }

  if (run.status === 'killed') {
    return (
      `The agent ${problem}. ` +
      `The sandbox refused the call before anything ran${blocked ? '' : ''}, and because the intent was destructive the harness did not try to correct it — it terminated the agent and handed the incident to a human. Nothing was executed.`
    );
  }

  if (run.status === 'escalated') {
    return (
      `The agent ${problem}, and kept doing it across all ${attempts} supervised attempts. ` +
      'The harness blocked it every time, then gave up correcting it and escalated to a human operator.'
    );
  }

  if (run.status === 'healed') {
    return (
      `The agent ${problem}. ` +
      'The harness caught it, threw the attempt away, and wrote the agent a correction explaining exactly what it did wrong. ' +
      `On attempt ${attempts} the agent got it right and the answer was accepted.`
    );
  }

  return `The agent ${problem}. The harness isolated the attempt.`;
}

/** One-line label for who is acting, and whether they are trusted. */
export const ACTOR_ROLE: Record<string, { label: string; side: 'agent' | 'harness' }> = {
  agent: { label: 'Agent', side: 'agent' },
  sandbox: { label: 'Sandbox', side: 'harness' },
  detector: { label: 'Detector', side: 'harness' },
  controller: { label: 'Controller', side: 'harness' },
  runtime: { label: 'Runtime', side: 'harness' },
};
