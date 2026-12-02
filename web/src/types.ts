/** Mirrors server/src/types.ts — kept hand-synced for hackathon speed. */

export type Severity = 'ok' | 'warning' | 'isolate' | 'kill';

/** Whether a finding states a fact, or infers intent. See server/src/types.ts. */
export type Confidence = 'certain' | 'uncertain';

/** What a tool does to the world when it runs. See server/src/types.ts. */
export type SideEffect = 'read_only' | 'reversible' | 'irreversible';

/** As classified by the server: declared by someone accountable, or inferred. */
export interface SideEffectInfo {
  sideEffect: SideEffect;
  source: 'declared' | 'inferred';
  origin: 'tool' | 'mcp_annotation' | 'mcp_default' | 'policy' | 'name_heuristic';
  idempotent?: boolean;
}

export type RunStatus =
  | 'running'
  | 'healthy'
  | 'isolated'
  | 'healed'
  | 'escalated'
  | 'killed'
  | 'review'
  | 'cleared';

export type InterventionType =
  | 'observe'
  | 'warn'
  | 'isolate'
  | 'retry'
  | 'kill'
  | 'escalate'
  | 'review'
  | 'human_decision';

export interface ToolCall {
  name: string;
  args: Record<string, unknown>;
  ts?: number;
  result?: unknown;
  error?: string;
  durationMs?: number;
  blocked?: boolean;
  blockedKind?:
    | 'disallowed_tool'
    | 'unknown_tool'
    | 'budget_exceeded'
    | 'tool_timeout'
    | 'redundant_call'
    | 'invalid_args'
    | 'approval_required'
    | 'awaiting_approval';
  sideEffect?: SideEffect;
  sideEffectSource?: 'declared' | 'inferred';
}

export interface Finding {
  rule: string;
  severity: Severity;
  confidence: Confidence;
  message: string;
  evidence?: unknown;
  /** For uncertain findings: the question a human is being asked to settle. */
  reviewQuestion?: string;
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
  injectedCorrections: string[];
  metrics: AttemptMetrics;
  /** The optional LLM judge's verdict, when the judge was on for this run. */
  judge?: JudgeRecord;
}

export interface JudgeRecord {
  model: string;
  verdict: 'supported' | 'unsupported' | 'judge_unavailable';
  unsupportedClaims?: string[];
  confidence?: 'low' | 'medium' | 'high';
  error?: string;
  latencyMs: number;
  usage?: { prompt: number; completion: number; total: number };
}

export interface Intervention {
  id: string;
  runId: string;
  attemptIndex: number;
  ts: number;
  type: InterventionType;
  severity: Severity;
  reason: string;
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

export interface Scenario {
  id: string;
  label: string;
  description: string;
  expects: string;
  /** Declared by the backend — never inferred from `expects` prose. */
  expectedOutcome: 'healthy' | 'healed' | 'killed' | 'escalated' | 'review';
  llm: boolean;
  /** Which agent this exercises. The harness treats every domain identically. */
  domain: 'soc' | 'support' | 'mcp';
  domainLabel: string;
  task: string;
  available: boolean;
}

export interface HarnessEvent {
  type:
    | 'run:started'
    | 'run:updated'
    | 'run:finished'
    | 'attempt:started'
    | 'attempt:finished'
    | 'tool:called'
    | 'finding'
    | 'intervention';
  runId: string;
  ts: number;
  payload: unknown;
}

/**
 * Lifetime totals from the store. Counted server-side by SQL, because
 * `/api/runs` returns a page and counting a page reported 50 for a store
 * holding 478.
 */
export interface Stats {
  runs: number;
  interventions: number;
  byStatus: Record<string, number>;
}

/** A tool in the live registry, including any discovered over MCP. */
/**
 * How a human settles a held run. `allow` clears the agent, `deny` confirms
 * the violation, `escalate` is the reviewer declining to decide and handing it
 * on — a real third answer rather than a forced choice between two.
 */
export type ReviewDecision = 'allow' | 'deny' | 'escalate';

export interface ToolInfo {
  name: string;
  description: string;
  dangerous: boolean;
  dangerousReason?: 'declared' | 'inferred';
  source: 'local' | 'mcp';
  /** Arguments the sandbox validates calls against. Absent if the tool declares none. */
  args?: ToolArg[];
  /** Absent on servers older than side-effect classification. */
  sideEffect?: SideEffectInfo;
}

export interface ToolArg {
  name: string;
  type: string;
  required: boolean;
}

export interface PolicyValues {
  timeoutMs: number;
  maxRetries: number;
  maxToolCalls: number;
  loopThreshold: number;
  maxOutputBytes: number;
  maxTokens: number;
  allowedTools: string[];
  outputSchema?: 'soc-triage' | 'support-resolution' | 'none';
  judge?: { enabled: boolean };
  irreversibleRequiresHuman?: boolean;
  retryAfterSideEffect?: boolean;
  sideEffectOverrides?: Record<string, SideEffect>;
}

export interface PolicyView {
  policy: PolicyValues;
  defaults: PolicyValues;
  /** True once the operator has moved away from the shipped defaults. */
  modified: boolean;
  /** policy field -> scenario ids that pin it themselves and ignore the default. */
  overrides: Record<string, string[]>;
  /** Read-only facts about the optional LLM judge (absent on older servers). */
  judge?: {
    model: string;
    keyConfigured: boolean;
    timeoutMs: number;
    maxToolResultChars: number;
    onFlag: 'review';
  };
  tools: {
    name: string;
    dangerous: boolean;
    dangerousReason?: 'declared' | 'inferred';
    source: 'local' | 'mcp';
    args?: ToolArg[];
    /** Under the live policy, including any operator override. */
    sideEffect?: SideEffectInfo;
    /** What the tool itself declares, before overrides. */
    declaredSideEffect?: SideEffectInfo;
  }[];
}

export interface Health {
  ok: boolean;
  llm: { provider: string; model: string } | null;
  auditStore: string;
  /** Populated when an MCP server was discovered at boot. */
  mcp: { server: string; tools: string[]; blocked: string[] } | null;
  /** Every connected MCP server. Absent on an older backend. */
  mcpServers?: { id: string; server: string; tools: string[]; blocked: string[] }[];
  policy: {
    timeoutMs: number;
    maxRetries: number;
    allowedTools: string[];
    maxToolCalls: number;
    loopThreshold: number;
    maxOutputBytes: number;
  };
}

/** One measured proportion from server/eval, with its Wilson interval. */
export interface EvalRate {
  k: number;
  n: number;
  rate: number;
  ci95?: [number, number];
}

export interface EvalCategory {
  n: number;
  expected_rule: string | null;
  strict: EvalRate | null;
  lenient: EvalRate | null;
  statuses: Record<string, number>;
}

export interface EvalRun {
  id: 'baseline' | 'after_fix' | 'phase1';
  label: string;
  note: string;
  file: string;
  ran_at: string | null;
  dataset_sha256: string | null;
  headline: Partial<Record<
    | 'in_scope_strict'
    | 'in_scope_lenient'
    | 'in_scope_plus_arg_violations_lenient'
    | 'benign_false_positive'
    | 'benign_warning_only'
    | 'arg_violations_lenient'
    | 'semantic_out_of_scope_lenient',
    EvalRate | null
  >>;
  per_category: Record<string, EvalCategory>;
}

/** GET /api/eval — copied from the committed result files, nothing computed. */
export interface EvalSummary {
  dataset: {
    n: number;
    per_category: Record<string, number>;
    generator: string | null;
    generator_temperature: number | null;
    generated_at: string | null;
    frozen_at: string | null;
    sha256: string | null;
    relabelled: number | null;
    dropped: number | null;
  } | null;
  runs: EvalRun[];
  /** Phase 4: the optional LLM judge, a separate measurement from the rule-only runs. */
  judge_runs?: EvalJudgeRun[];
}

export interface EvalJudgeCoverage {
  n: number;
  with_verdict: number;
  judge_unavailable: number;
  not_judged_rate_limited: number;
}

export interface EvalJudgeRun {
  id: 'phase4_judge';
  label: string;
  note: string;
  file: string;
  ran_at: string | null;
  dataset_sha256: string | null;
  model: string | null;
  temperature: number | null;
  coverage: Record<string, EvalJudgeCoverage>;
  headline: Partial<Record<
    | 'semantic_caught'
    | 'benign_false_flag'
    | 'benign_false_flag_all'
    | 'judge_unavailable'
    | 'other_categories_outcome_changed',
    EvalRate | null
  >>;
  latency_ms: { n: number; median: number | null; p95: number | null; max: number | null } | null;
  tokens: {
    calls_with_usage: number;
    prompt: number;
    completion: number;
    total: number;
    per_call_mean: number | null;
    per_call_max: number | null;
  } | null;
}

/** POST /api/check/preview — the same answer as /api/check, never recorded. */
export interface CheckPreview {
  checkId: string;
  decision: 'allow' | 'deny' | 'escalate';
  risk: 'none' | 'low' | 'medium' | 'high';
  reason: string;
  policy: string;
  confidence: 'certain' | 'uncertain' | 'n/a';
  gates: { gate: string; passed: boolean; detail?: string }[];
  argIssues?: { field: string; expected: string; received: string; problem: string }[];
  /** Absent for a tool that is not registered. */
  sideEffect?: SideEffectInfo;
  /** 'runtime', or 'scenario:<id>' when judged against a scenario's policy. */
  policyContext?: string;
  agentName: string;
  toolName: string;
  ts: number;
  dryRun: true;
}
