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
import { TOOLS } from './harness/tools.js';
import { activeBridge, initMcp } from './mcp/bridge.js';
import { getRun, listRuns, resolveReview, superviseRun } from './harness/runner.js';
import { DEFAULT_POLICY } from './types.js';

const app = express();
app.use(cors());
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
        (s.llm ? groqEnabled() : true) && (s.requiresMcp ? !!activeBridge : true),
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
      source: t.description.startsWith('[MCP]') ? 'mcp' : 'local',
    })),
  ),
);

app.get('/api/runs', (req, res) => {
  const limit = Math.min(Number(req.query.limit) || 50, 200);
  res.json(listRuns(limit));
});

app.get('/api/runs/:id', (req, res) => {
  const run = getRun(req.params.id);
  if (!run) return res.status(404).json({ error: 'run not found' });
  res.json(run);
});

app.get('/api/audit', (req, res) => {
  const runId = typeof req.query.runId === 'string' ? req.query.runId : undefined;
  res.json(auditStore.listInterventions(runId));
});

/**
 * Kick off a supervised run. Returns immediately with the run id — the
 * dashboard follows the rest over SSE so judges watch it happen live.
 */
app.post('/api/runs', async (req, res) => {
  const scenarioId = String(req.body?.scenario ?? 'llm_healthy');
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
    agentName: `${scenario.domain === 'support' ? 'support-resolution' : 'soc-triage'} (${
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
app.post('/api/runs/:id/review', (req, res) => {
  const decision = String(req.body?.decision ?? '');
  if (decision !== 'confirm' && decision !== 'override') {
    return res
      .status(400)
      .json({ error: "decision must be 'confirm' or 'override'" });
  }

  const run = resolveReview(
    req.params.id,
    decision,
    typeof req.body?.reviewer === 'string' ? req.body.reviewer : undefined,
    typeof req.body?.note === 'string' ? req.body.note : undefined,
  );
  if (!run) {
    return res
      .status(409)
      .json({ error: 'run not found, or not awaiting review' });
  }
  res.json(run);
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

// Discover MCP tools before serving, so scenario availability is accurate.
// Never fatal: the harness runs fine without an MCP server.
await initMcp();

const port = Number(process.env.PORT) || 8787;
app.listen(port, () => {
  console.log(`[sentinel] harness listening on http://localhost:${port}`);
  console.log(
    `[sentinel] LLM: ${groqEnabled() ? `groq / ${GROQ_MODEL}` : 'offline simulation (no GROQ_API_KEY)'}`,
  );
});
