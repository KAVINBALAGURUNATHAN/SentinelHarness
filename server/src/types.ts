/**
 * SentinelHarness — shared domain types.
 *
 * A "run" is one supervised execution of an agent task. A run contains one or
 * more "attempts" (the agent's original try plus any healed retries). Every
 * attempt produces zero or more "findings" from the anomaly detector, and any
 * finding severe enough produces an "intervention" recorded in the audit log.
 */

export type Severity = 'ok' | 'warning' | 'isolate' | 'kill';

export type RunStatus =
  | 'running'
  | 'healthy'
  | 'isolated'
  | 'healed'
  | 'escalated'
  | 'killed';

export type InterventionType =
  | 'observe'
  | 'warn'
  | 'isolate'
  | 'retry'
  | 'kill'
  | 'escalate';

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
}

/** What an agent function returns to the harness. */
export interface AgentResult {
  output: unknown;
  toolCalls: ToolCall[];
  /** Raw model text, kept for the audit trail. */
  raw?: string;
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
  message: string;
  evidence?: unknown;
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
}

export interface AttemptMetrics {
  durationMs: number;
  toolCallCount: number;
  blockedToolCalls: number;
  distinctToolCalls: number;
  outputBytes: number;
  schemaValid: boolean;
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
  /** Optional expected output shape, validated by the detector. */
  outputSchema?: 'soc-triage' | 'support-resolution' | 'none';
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
  outputSchema: 'soc-triage',
};
