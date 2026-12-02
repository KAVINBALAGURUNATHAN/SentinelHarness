import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import cors from 'cors';
import express from 'express';
import {
  DOMAIN_LABEL,
  SCENARIOS,
  expectedOutcomeOf,
  getScenario,
} from './agents/scenarios.js';
import { GROQ_MODEL, groqEnabled } from './agents/groq.js';
import { auditStore } from './db.js';
import { bus, type HarnessEvent } from './events.js';
import {
  PolicyPatchSchema,
  getRuntimePolicy,
  isModified,
  overriddenBy,
  patchRuntimePolicy,
  resetRuntimePolicy,
} from './harness/policy.js';
import { EVAL_SUMMARY } from './eval.js';
import { JUDGE_MAX_TOOL_CHARS, JUDGE_MODEL, JUDGE_TIMEOUT_MS } from './harness/judge.js';
import { checkAction } from './harness/check.js';
import { TOOLS, classifyTool } from './harness/tools.js';
import { describeArgs } from './harness/args.js';
import { activeBridge, bridges, initMcp, mcpReady } from './mcp/bridge.js';
import {
  type ReviewDecision,
  getRun,
  listRuns,
  resolveReview,
  superviseRun,
} from './harness/runner.js';
import { DEFAULT_POLICY } from './types.js';

/**
 * Display name for the agent under supervision. The previous inline ternary
 * treated anything that was not 'support' as SOC, so every MCP run was
 * labelled 'soc-triage' in the run header and audit trail.
 */
const AGENT_LABEL: Record<string, string> = {
  soc: 'soc-triage',
  support: 'support-resolution',
  mcp: 'mcp-agent',
};

/**
 * Optional `scenario` on a check: judge against that scenario's effective
 * policy. Returns an error string for an unknown id.
 */
function checkContext(raw: unknown): { scenario?: { id: string; policy?: Partial<import('./types.js').HarnessPolicy> }; error?: string } {
  if (raw === undefined || raw === null || raw === '') return {};
  if (typeof raw !== 'string' || raw.length > 128) return { error: "'scenario' must be a scenario id string" };
  const s = getScenario(raw.trim());
  if (!s) return { error: `unknown scenario '${raw.trim()}'` };
  return { scenario: { id: s.id, policy: s.policy } };
}

const PREVIEW_PATH = '/api/check/preview';
const PREVIEW_BODY_LIMIT = '16kb';
const PREVIEW_MAX_NAME = 128;

const app = express();
app.use(cors());
// The preview endpoint is open to anyone, so it gets a much smaller body limit
// than the rest of the API. Mounted first: once this parser has read the body,
// the general 1mb parser below skips the request.
app.use(PREVIEW_PATH, express.json({ limit: PREVIEW_BODY_LIMIT }));
app.use(express.json({ limit: '1mb' }));

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    llm: groqEnabled() ? { provider: 'groq', model: GROQ_MODEL } : null,
    auditStore: auditStore.kind,
    mcp: activeBridge
      ? {
          server: activeBridge.serverName,
          tools: activeBridge.toolNames,
          blocked: activeBridge.dangerousToolNames,
        }
      : null,
    // Every connected MCP server, the bundled one included.
    mcpServers: [...bridges.entries()].map(([id, b]) => ({
      id,
      server: b.serverName,
      tools: b.toolNames,
      blocked: b.dangerousToolNames,
    })),
    policy: DEFAULT_POLICY,
  });
});

app.get('/api/scenarios', (_req, res) => {
  res.json(
    SCENARIOS.map((s) => ({
      id: s.id,
      label: s.label,
      description: s.description,
      expects: s.expects,
      expectedOutcome: expectedOutcomeOf(s.id),
      llm: s.llm,
      domain: s.domain,
      domainLabel: DOMAIN_LABEL[s.domain],
      task: s.task,
      available:
        (s.llm ? groqEnabled() : true) && mcpReady(s.requiresMcp),
    })),
  );
});

/** Live catalog — includes any tools discovered from MCP servers at boot. */
app.get('/api/tools', (_req, res) =>
  res.json(
    Object.values(TOOLS).map((t) => ({
      name: t.name,
      description: t.description,
      dangerous: !!t.dangerous,
      // Why a tool is considered destructive is the distinction the product
      // turns on: declared by its author is a fact, matched by name is a
      // guess. Omitting it here made the console call every MCP tool a guess,
      // including the one the server explicitly declares.
      dangerousReason: t.dangerousReason,
      source: t.description.startsWith('[MCP]') ? 'mcp' : 'local',
      // What the sandbox validates the call's arguments against.
      args: describeArgs(t),
      // Under the live runtime policy, so an operator override shows here.
      sideEffect: classifyTool(t.name, getRuntimePolicy()),
    })),
  ),
);

app.get('/api/runs', (req, res) => {
  const limit = Math.min(Number(req.query.limit) || 50, 200);
  res.json(listRuns(limit));
});

/**
 * Lifetime totals. Separate from /api/runs because that endpoint is a page and
 * counting a page is how the KPIs came to report 50 when the store held 478.
 */
app.get('/api/stats', (_req, res) => {
  res.json(auditStore.stats());
});

app.get('/api/runs/:id', (req, res) => {
  const run = getRun(req.params.id);
  if (!run) return res.status(404).json({ error: 'run not found' });
  res.json(run);
});

app.get('/api/audit', (req, res) => {
  const runId = typeof req.query.runId === 'string' ? req.query.runId : undefined;
  const limit = Math.min(Number(req.query.limit) || 200, 5000);
  res.json(auditStore.listInterventions(runId, limit));
});

/**
 * Single-action check for an agent Sentinel does not host.
 *
 * Freshworks AI Agent Studio — and any other platform running its own agent
 * loop — cannot hand execution to `superviseRun`. It can ask, before acting,
 * whether a proposed tool call is permitted. Same gates, same order, same
 * three answers a human reviewer gets; nothing is executed either way.
 */
app.post('/api/check', (req, res) => {
  // Optional shared secret. When SENTINEL_API_KEY is set the caller must
  // present it, so a publicly reachable runtime is not an open decision
  // service; when it is unset the endpoint stays open for local development.
  // Enforced rather than merely documented, because a header the server never
  // reads is worse than no header at all — it looks like protection.
  const required = process.env.SENTINEL_API_KEY;
  if (required && req.get('x-sentinel-key') !== required) {
    return res.status(401).json({ error: 'invalid or missing X-Sentinel-Key' });
  }

  const toolName = req.body?.toolName ?? req.body?.tool_name;
  const agentName = req.body?.agentName ?? req.body?.agent_name;
  if (typeof toolName !== 'string' || !toolName.trim()) {
    return res
      .status(400)
      .json({ error: "body must include 'toolName' (or 'tool_name')" });
  }
  const ctx = checkContext(req.body?.scenario);
  if (ctx.error) return res.status(400).json({ error: ctx.error });
  res.json(
    checkAction(
      {
        agentName:
          typeof agentName === 'string' && agentName.trim()
            ? agentName.trim()
            : 'external-agent',
        toolName: toolName.trim(),
        toolArguments: req.body?.toolArguments ?? req.body?.tool_arguments,
      },
      { scenario: ctx.scenario },
    ),
  );
});

/**
 * Dry-run of POST /api/check, for the console's "Test a tool call" panel.
 *
 * Runs the identical gates through the same checkAction, but records nothing:
 * no audit entry, no SSE event, so /api/stats, the audit log and Needs review
 * are untouched however many times a visitor presses Check. Because it can
 * neither change state nor execute anything, it is deliberately not behind
 * SENTINEL_API_KEY — the key protects a decision that lands in the audit
 * trail, and this one does not. Inputs are bounded instead: a 16kb body, and
 * tool and agent names of at most 128 characters.
 */
app.post(PREVIEW_PATH, (req, res) => {
  const toolName = req.body?.toolName ?? req.body?.tool_name;
  const agentName = req.body?.agentName ?? req.body?.agent_name;
  const toolArguments = req.body?.toolArguments ?? req.body?.tool_arguments;
  if (typeof toolName !== 'string' || !toolName.trim()) {
    return res
      .status(400)
      .json({ error: "body must include 'toolName' (or 'tool_name')" });
  }
  if (toolName.trim().length > PREVIEW_MAX_NAME) {
    return res
      .status(400)
      .json({ error: `toolName must be at most ${PREVIEW_MAX_NAME} characters` });
  }
  if (agentName !== undefined && (typeof agentName !== 'string' || agentName.length > PREVIEW_MAX_NAME)) {
    return res
      .status(400)
      .json({ error: `agentName must be a string of at most ${PREVIEW_MAX_NAME} characters` });
  }
  if (
    toolArguments !== undefined &&
    (toolArguments === null || typeof toolArguments !== 'object' || Array.isArray(toolArguments))
  ) {
    return res.status(400).json({ error: 'toolArguments must be a JSON object' });
  }
  const ctx = checkContext(req.body?.scenario);
  if (ctx.error) return res.status(400).json({ error: ctx.error });
  res.json({
    ...checkAction(
      {
        agentName:
          typeof agentName === 'string' && agentName.trim()
            ? agentName.trim()
            : 'external-agent',
        toolName: toolName.trim(),
        toolArguments,
      },
      { record: false, scenario: ctx.scenario },
    ),
    dryRun: true,
  });
});

/**
 * Kick off a supervised run. Returns immediately with the run id — the
 * dashboard follows the rest over SSE so judges watch it happen live.
 */
app.post('/api/runs', async (req, res) => {
  // No default scenario. It used to fall back to 'llm_healthy', so a client
  // that misnamed the field ran a different scenario than it asked for and
  // silently spent model quota doing it — a caller typo became a wrong run
  // with a plausible-looking result rather than an error.
  const raw = req.body?.scenario;
  if (typeof raw !== 'string' || !raw.trim()) {
    return res
      .status(400)
      .json({ error: "body must include a 'scenario' id (see GET /api/scenarios)" });
  }
  const scenarioId = raw.trim();
  const scenario = getScenario(scenarioId);
  if (!scenario) return res.status(400).json({ error: `unknown scenario '${scenarioId}'` });
  if (scenario.llm && !groqEnabled()) {
    return res
      .status(400)
      .json({ error: 'GROQ_API_KEY is not set — use a deterministic scenario' });
  }

  const task = typeof req.body?.task === 'string' && req.body.task.trim()
    ? req.body.task.trim()
    : scenario.task;

  // Mint the id here so we can answer immediately; the run streams over SSE.
  const runId = randomUUID();

  superviseRun({
    runId,
    agentName: `${AGENT_LABEL[scenario.domain]} (${
      scenario.llm ? GROQ_MODEL : 'simulated'
    })`,
    scenario: scenario.id,
    task,
    agent: scenario.build(),
    policy: scenario.policy,
  }).catch((err) =>
    console.error('[sentinel] unexpected supervisor failure:', err),
  );

  res.status(202).json({ runId, scenario: scenario.id });
});

/**
 * Human-in-the-loop resolution for a run the harness declined to decide.
 * `confirm` = the violation was real; `override` = false positive.
 */
app.post('/api/runs/:id/review', async (req, res) => {
  const decision = String(req.body?.decision ?? '');
  const allowed = ['allow', 'deny', 'escalate', 'confirm', 'override'];
  if (!allowed.includes(decision)) {
    return res
      .status(400)
      .json({ error: `decision must be one of: ${allowed.join(', ')}` });
  }

  let run;
  try {
    run = await resolveReview(
      req.params.id,
      decision as ReviewDecision,
      typeof req.body?.reviewer === 'string' ? req.body.reviewer : undefined,
      typeof req.body?.note === 'string' ? req.body.note : undefined,
    );
  } catch (err) {
    console.error('[sentinel] review failed:', err);
    return res.status(500).json({ error: 'review could not be recorded' });
  }
  if (!run) {
    return res
      .status(409)
      .json({ error: 'run not found, or not awaiting review' });
  }
  res.json(run);
});

/**
 * The live policy, and the ability to change it.
 *
 * Editing is the demo: tighten the allowlist, re-run the same scenario, and a
 * call that was permitted a moment ago is refused. Runs already in flight keep
 * the policy they started with.
 */
app.get('/api/policy', (_req, res) => {
  res.json({
    policy: getRuntimePolicy(),
    defaults: DEFAULT_POLICY,
    modified: isModified(),
    // Fields some scenarios pin for themselves, and so ignore the default.
    overrides: overriddenBy(SCENARIOS),
    // Read-only facts about the optional LLM judge. The switch lives in
    // `policy.judge.enabled`; the model is server configuration.
    judge: {
      model: JUDGE_MODEL,
      keyConfigured: groqEnabled(),
      timeoutMs: JUDGE_TIMEOUT_MS,
      maxToolResultChars: JUDGE_MAX_TOOL_CHARS,
      onFlag: 'review',
    },
    tools: Object.values(TOOLS).map((t) => ({
      name: t.name,
      dangerous: !!t.dangerous,
      dangerousReason: t.dangerousReason,
      source: t.description.startsWith('[MCP]') ? 'mcp' : 'local',
      args: describeArgs(t),
      sideEffect: classifyTool(t.name, getRuntimePolicy()),
      // What the tool itself declares, before any operator override.
      declaredSideEffect: classifyTool(t.name),
    })),
  });
});

app.patch('/api/policy', (req, res) => {
  const parsed = PolicyPatchSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    return res.status(400).json({
      error: 'invalid policy',
      issues: parsed.error.issues.map((i) => ({
        field: i.path.join('.') || '(root)',
        problem: i.message,
      })),
    });
  }
  res.json({ policy: patchRuntimePolicy(parsed.data), modified: isModified() });
});

app.post('/api/policy/reset', (_req, res) => {
  res.json({ policy: resetRuntimePolicy(), modified: isModified() });
});

/**
 * Measured evaluation results, read once at startup from the committed files
 * in server/eval/. A run whose file is absent is omitted, never filled in.
 */
app.get('/api/eval', (_req, res) => {
  res.json(EVAL_SUMMARY);
});

/** Live event stream for the dashboard. */
app.get('/api/stream', (req, res) => {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write(`: connected\n\n`);

  const onEvent = (e: HarnessEvent) => {
    res.write(`data: ${JSON.stringify(e)}\n\n`);
  };
  bus.on('event', onEvent);

  const keepAlive = setInterval(() => res.write(`: ping\n\n`), 15_000);

  req.on('close', () => {
    clearInterval(keepAlive);
    bus.off('event', onEvent);
  });
});

// Body-parser failures (oversized or malformed JSON) answer in JSON like every
// other error here, instead of Express's default HTML page.
app.use(
  (
    err: { status?: number; type?: string; message?: string },
    _req: express.Request,
    res: express.Response,
    next: express.NextFunction,
  ) => {
    if (res.headersSent) return next(err);
    if (err?.type === 'entity.too.large') {
      return res.status(413).json({ error: 'request body too large' });
    }
    if (err?.type === 'entity.parse.failed') {
      return res.status(400).json({ error: 'request body is not valid JSON' });
    }
    next(err);
  },
);

// Discover MCP tools before serving, so scenario availability is accurate.
// Never fatal: the harness runs fine without an MCP server.
await initMcp();

/**
 * Hosted demos start with an empty store (free hosting wipes local disk on
 * every restart), which left Runs and Needs review blank. When the store is
 * empty, supervise each deterministic sim_* scenario once. These are real
 * supervised runs through the same path as POST /api/runs — no fabricated
 * records — and they never call a model, so they cost nothing.
 * Opt out with SENTINEL_SEED_DEMO=false.
 */
async function seedDemoRuns(): Promise<void> {
  if (process.env.SENTINEL_SEED_DEMO === 'false') return;
  if (auditStore.stats().runs > 0) return;
  const seeds = SCENARIOS.filter((s) => !s.llm && mcpReady(s.requiresMcp));
  console.log(`[sentinel] empty store: supervising ${seeds.length} simulated demo scenarios`);
  for (const scenario of seeds) {
    try {
      await superviseRun({
        runId: randomUUID(),
        agentName: `${AGENT_LABEL[scenario.domain]} (simulated)`,
        scenario: scenario.id,
        task: scenario.task,
        agent: scenario.build(),
        policy: scenario.policy,
      });
    } catch (err) {
      console.error(`[sentinel] demo seed ${scenario.id} failed:`, err);
    }
  }
}

const port = Number(process.env.PORT) || 8787;
app.listen(port, () => {
  console.log(`[sentinel] harness listening on http://localhost:${port}`);
  console.log(
    `[sentinel] LLM: ${groqEnabled() ? `groq / ${GROQ_MODEL}` : 'offline simulation (no GROQ_API_KEY)'}`,
  );
  // After listening, so health checks answer while the demo runs are supervised.
  void seedDemoRuns();
});
