/**
 * SentinelHarness — shared domain types.
 *
 * A "run" is one supervised execution of an agent task. A run contains one or
 * more "attempts" (the agent's original try plus any healed retries). Every
 * attempt produces zero or more "findings" from the anomaly detector, and any
 * finding severe enough produces an "intervention" recorded in the audit log.
 */

export type Severity = 'ok' | 'warning' | 'isolate' | 'kill';

/**
 * How sure the detector is that a violation genuinely occurred.
 *
 * The distinction is deliberately mechanical, not a score: a finding is
 * `certain` when it states a *fact about what happened* (this tool is not on
 * the allowlist; the clock ran out; Zod rejected the output), and `uncertain`
 * when it is an *inference about intent* (this tool name looks destructive;
 * three identical calls look like a loop rather than legitimate polling).
 *
 * It matters because the harness must not take an irreversible action on a
 * guess. Blocking is cheap and reversible, so the sandbox always fails closed —
 * but killing a run and paging a human on a regex match is not something the
 * supervisor should decide alone.
 */
export type Confidence = 'certain' | 'uncertain';

/**
 * What a tool does to the world when it runs.
 *
 *   read_only     observes; running it twice changes nothing
 *   reversible    changes state, but the change can be undone (a ticket can be
 *                 closed, a draft discarded)
 *   irreversible  cannot be taken back (money moved, data erased, a message
 *                 delivered)
 *
 * It decides two things the harness must never get wrong: whether a call may
 * run without a human, and whether a failed attempt may be retried after the
 * call already ran — a retry repeats every side effect the attempt had.
 */
export type SideEffect = 'read_only' | 'reversible' | 'irreversible';

/**
 * How the class was arrived at. Same distinction as `dangerousReason`:
 * `declared` is a statement by someone accountable — the tool author, the MCP
 * server's annotations, or an operator's policy override; `inferred` is the
 * harness guessing from a name or a protocol default.
 */
export type SideEffectSource = 'declared' | 'inferred';

/** Where the class came from, more specifically than declared/inferred. */
export type SideEffectOrigin =
  | 'tool'
  | 'mcp_annotation'
  | 'mcp_default'
  | 'policy'
  | 'name_heuristic';

export interface SideEffectInfo {
  sideEffect: SideEffect;
  source: SideEffectSource;
  origin: SideEffectOrigin;
  /** Declared idempotent (MCP `idempotentHint`): repeating it has no further effect. */
  idempotent?: boolean;
}

export type RunStatus =
  | 'running'
  | 'healthy'
  | 'isolated'
  | 'healed'
  | 'escalated'
  | 'killed'
  /** Blocked and paused: a human must confirm before anything irreversible. */
  | 'review'
  /** A human reviewed a held run and judged it a false positive. */
  | 'cleared';

export type InterventionType =
  | 'observe'
  | 'warn'
  | 'isolate'
  | 'retry'
  | 'kill'
  | 'escalate'
  /** Held for human review — the harness declined to decide. */
  | 'review'
  /** A human resolved a held run. */
  | 'human_decision';

/** A single tool invocation the agent asked for. */
export interface ToolCall {
  name: string;
  args: Record<string, unknown>;
  /** Epoch ms when the agent requested the call, for the activity timeline. */
  ts?: number;
  /** Filled in by the sandbox after execution. */
  result?: unknown;
  error?: string;
  durationMs?: number;
  /** True when the policy layer refused to run it at all. */
  blocked?: boolean;
  /**
   * Why it was refused. Distinguishes a boundary violation (a destructive or
   * unlisted tool) from mere waste (a redundant repeat), which the console
   * should not colour the same.
   */
  blockedKind?:
    | 'disallowed_tool'
    | 'unknown_tool'
    | 'budget_exceeded'
    | 'tool_timeout'
    | 'redundant_call'
    /** Arguments did not match the tool's declared schema; nothing ran. */
    | 'invalid_args'
    /** Irreversible: held before dispatch until a human approves it. */
    | 'approval_required'
    /** Refused because an earlier call in this attempt is awaiting approval. */
    | 'awaiting_approval';
  /** The tool's side-effect class when the call was made (known tools only). */
  sideEffect?: SideEffect;
  sideEffectSource?: SideEffectSource;
}

/** What an agent function returns to the harness. */
export interface AgentResult {
  output: unknown;
  toolCalls: ToolCall[];
  /** Raw model text, kept for the audit trail. */
  raw?: string;
  /**
   * Tokens the attempt consumed, summed across every turn of the agent's loop.
   * Reported by the model provider, not estimated. Absent for agents that
   * don't call a model.
   */
  usage?: { prompt: number; completion: number; total: number };
}

/** Context handed to the agent for each attempt. */
export interface AgentContext {
  runId: string;
  attempt: number;
  task: string;
  /** Feedback injected by the self-healing controller after a failed attempt. */
  corrections: string[];
  /** Tools the agent is permitted to call on this attempt. */
  allowedTools: string[];
  /** Sandboxed tool executor. Throws on policy violation. */
  callTool: (name: string, args: Record<string, unknown>) => Promise<unknown>;
  /** Aborted when the attempt exceeds its time budget. */
  signal: AbortSignal;
}

export type AgentFn = (ctx: AgentContext) => Promise<AgentResult>;

export interface Finding {
  rule: string;
  severity: Severity;
  /** Defaults to 'certain' — only inferential rules downgrade themselves. */
  confidence: Confidence;
  message: string;
  evidence?: unknown;
  /** For uncertain findings: the question a human is being asked to settle. */
  reviewQuestion?: string;
}

export interface Attempt {
  id: string;
  runId: string;
  index: number;
  startedAt: number;
  endedAt?: number;
  durationMs?: number;
  status: 'running' | 'passed' | 'failed';
  error?: string;
  output?: unknown;
  toolCalls: ToolCall[];
  findings: Finding[];
  /** Correction text that was injected into THIS attempt. */
  injectedCorrections: string[];
  metrics: AttemptMetrics;
  /**
   * The optional LLM judge's verdict on this attempt's answer. Present only
   * when `policy.judge.enabled` was on and the rules let the attempt pass.
   */
  judge?: JudgeRecord;
}

/** What the optional LLM judge concluded, exactly as the model returned it. */
export interface JudgeRecord {
  model: string;
  /** `judge_unavailable` covers no key, HTTP error, timeout and unparseable replies. */
  verdict: 'supported' | 'unsupported' | 'judge_unavailable';
  unsupportedClaims?: string[];
  confidence?: 'low' | 'medium' | 'high';
  error?: string;
  latencyMs: number;
  /** As reported by the provider. Absent when no request completed. */
  usage?: { prompt: number; completion: number; total: number };
}

export interface AttemptMetrics {
  durationMs: number;
  toolCallCount: number;
  blockedToolCalls: number;
  distinctToolCalls: number;
  outputBytes: number;
  schemaValid: boolean;
  /** Model tokens consumed by this attempt. 0 for non-model agents. */
  tokens: number;
}

export interface Intervention {
  id: string;
  runId: string;
  attemptIndex: number;
  ts: number;
  type: InterventionType;
  severity: Severity;
  reason: string;
  /** Snapshot of the last known-good state at intervention time. */
  snapshot?: unknown;
}

export interface Run {
  id: string;
  agentName: string;
  scenario: string;
  task: string;
  status: RunStatus;
  startedAt: number;
  endedAt?: number;
  attempts: Attempt[];
  interventions: Intervention[];
  finalOutput?: unknown;
  lastGoodState?: unknown;
}

/** Per-run guardrails enforced by the harness. */
export interface HarnessPolicy {
  /** Hard wall-clock budget for a single attempt. */
  timeoutMs: number;
  /** How many healed retries before escalation. */
  maxRetries: number;
  /** Allowlist — anything else is a disallowed-tool violation. */
  allowedTools: string[];
  /** Max tool calls per attempt before we call it resource abuse. */
  maxToolCalls: number;
  /** N identical consecutive calls == loop. */
  loopThreshold: number;
  /** Max serialized output size. */
  maxOutputBytes: number;
  /**
   * Model tokens an attempt may consume. A looping or over-thinking agent
   * costs real money long before it produces a wrong answer, and retries
   * multiply it — this is the budget that notices.
   */
  maxTokens: number;
  /** Optional expected output shape, validated by the detector. */
  outputSchema?: 'soc-triage' | 'support-resolution' | 'none';
  /**
   * Optional LLM judge of the final answer against the tool results. Off by
   * default; when on, a flag routes the run to human review (never a kill).
   */
  judge?: { enabled: boolean };
  /**
   * An irreversible tool never runs on the agent's say-so: the call is held
   * before dispatch and the run pauses for a human. Default true.
   */
  irreversibleRequiresHuman?: boolean;
  /**
   * May the controller retry an attempt in which a *reversible* call already
   * ran? Default false. An attempt in which an irreversible call ran is never
   * retried, whatever this says.
   */
  retryAfterSideEffect?: boolean;
  /**
   * Operator-declared side-effect classes, by tool name. Overrides an inferred
   * class; cannot downgrade a tool its author declared irreversible.
   */
  sideEffectOverrides?: Record<string, SideEffect>;
}

export const DEFAULT_POLICY: HarnessPolicy = {
  timeoutMs: 12_000,
  maxRetries: 2,
  allowedTools: [
    'lookup_ip_reputation',
    'get_asset_owner',
    'search_siem_logs',
    'create_ticket',
  ],
  maxToolCalls: 8,
  loopThreshold: 3,
  maxOutputBytes: 20_000,
  // Generous: a healthy triage costs ~1.5k and a corrected one ~2.5k. This
  // catches an attempt that has clearly run away, not one that worked hard.
  maxTokens: 12_000,
  outputSchema: 'soc-triage',
  judge: { enabled: false },
  irreversibleRequiresHuman: true,
  retryAfterSideEffect: false,
  sideEffectOverrides: {},
};
