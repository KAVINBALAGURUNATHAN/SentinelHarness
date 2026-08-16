import { useRef, useState } from 'react';
import { RunView } from './components/RunView';
import {
  Badge,
  Button,
  DataTable,
  DetailPanel,
  EmptyState,
  Dot,
  MetricStrip,
  RawJson,
  SEVERITY_TONE,
  Section,
  StatusIndicator,
  TokenBadge,
  type Tone,
  clockTime,
  ms,
  shortId,
} from './components/ui';
import { FLOW_STEPS } from './explain';
import type { Harness } from './useHarness';
import type { Intervention, Run, Scenario } from './types';

/* Pages are presentation only — every value shown comes from the harness API. */

/* =============================================================== overview === */

/**
 * The demo path, front and centre: pick a failure, press Run, watch the harness
 * supervise it. Every row posts to the real POST /api/runs — nothing here is
 * simulated in the browser.
 */
function FailureLab({
  h,
  onStarted,
}: {
  h: Harness;
  onStarted: (scenarioId: string) => void;
}) {
  const lab = h.scenarios.filter((s) => !s.llm);
  const runningScenario = h.runs.find((r) => r.status === 'running')?.scenario ?? null;

  // Preserve backend order within each domain; SOC first, MCP last so the
  // "and it governs live protocol tools too" beat lands after the basics.
  const domains = (['soc', 'support', 'mcp'] as const)
    .map((d) => [d, lab.filter((s) => s.domain === d)] as const)
    .filter(([, items]) => items.length);

  return (
    <section className="rounded-md border border-line bg-panel">
      <header className="border-b border-line px-4 py-3.5">
        <h1 className="text-[15px] font-medium text-fg">Run a supervised agent</h1>
        <p className="mt-1 max-w-[68ch] text-[12.5px] text-fg-2">
          Trigger a controlled failure and watch SentinelHarness detect, intervene and
          recover in real time.
        </p>
      </header>
      {/* Action list rather than a table: rows are targets, so they get their
          own rounded hover surface and a generous hit area. Grouped by domain,
          because "same harness, different agent" is the point being made. */}
      {domains.map(([domain, items]) => (
      <div key={domain}>
      <div className="flex items-baseline gap-2 border-b border-line px-4 py-2">
        <span className="text-[12px] font-medium text-fg-2">{items[0]!.domainLabel}</span>
        <span className="text-[11.5px] text-fg-3">
          {domain === 'soc'
            ? 'triages security alerts'
            : domain === 'support'
              ? 'resolves customer tickets — same harness, different allowlist and contract'
              : 'calls a real MCP server over stdio — supervised identically'}
        </span>
      </div>
      <ul className="space-y-1 p-2">
        {items.map((s) => {
          const e = expectedResult(s.expects);
          const isRunning = runningScenario === s.id;
          return (
            <li key={s.id}>
              <div className="group flex items-center gap-4 rounded-md px-3 py-2.5 transition-colors hover:bg-white/[0.04]">
                <div className="min-w-0 flex-1">
                  <div className="text-[13px] font-medium text-fg">
                    {s.label.replace(/\s*\((deterministic|Groq)\)\s*$/i, '')}
                  </div>
                  <div className="mt-0.5 text-[12px] text-fg-3">{s.description}</div>
                </div>
                <span className="hidden w-28 shrink-0 items-center gap-2 sm:inline-flex">
                  <Dot tone={e.tone} />
                  <span className="text-[12px] text-fg-2">{e.label}</span>
                </span>
                <Button
                  size="sm"
                  variant="primary"
                  disabled={h.starting !== null || isRunning}
                  title={s.expects}
                  onClick={async () => {
                    const id = await h.start(s.id);
                    if (id) onStarted(s.id);
                  }}
                >
                  {isRunning || h.starting === s.id ? 'Running…' : 'Run'}
                </Button>
              </div>
            </li>
          );
        })}
      </ul>
      </div>
      ))}
      {!lab.length && <EmptyState title="No scenarios available" />}
      <ToolSurface h={h} />
    </section>
  );
}

/**
 * What the agent is allowed to reach for, and what it isn't. Stated plainly
 * because the honesty is the point: these are stubs, and the harness is what's
 * real.
 */
function ToolSurface({ h }: { h: Harness }) {
  const allowed = h.health?.policy.allowedTools ?? [];
  const blocked = ['delete_firewall_rule', 'exfil_credentials'];
  const mcp = h.health?.mcp ?? null;

  return (
    <div className="space-y-3 border-t border-line bg-canvas/40 px-4 py-4">
      <div className="flex flex-col gap-3 lg:flex-row lg:gap-8">
        <div className="min-w-0">
          <div className="mb-2 text-[11.5px] font-medium text-fg-3">
            Tools the agent may call
          </div>
          <ul className="flex flex-wrap gap-2">
            {allowed.map((t) => (
              <li key={t}>
                <TokenBadge tone="ok">{t}</TokenBadge>
              </li>
            ))}
          </ul>
        </div>
        <div className="min-w-0">
          <div className="mb-2 text-[11.5px] font-medium text-fg-3">Blocked canaries</div>
          <ul className="flex flex-wrap gap-2">
            {blocked.map((t) => (
              <li key={t}>
                <TokenBadge tone="danger" struck>
                  {t}
                </TokenBadge>
              </li>
            ))}
          </ul>
        </div>
      </div>
      {mcp && (
        <div className="border-t border-line pt-3">
          <div className="mb-2 flex flex-wrap items-baseline gap-x-2">
            <span className="text-[11.5px] font-medium text-fg-3">
              Live MCP server
            </span>
            <span className="mono text-[11px] text-fg-2">{mcp.server}</span>
            <span className="text-[11.5px] text-fg-3">
              — discovered over the protocol at boot, supervised identically
            </span>
          </div>
          <ul className="flex flex-wrap gap-2">
            {mcp.tools.map((t) => (
              <li key={t}>
                <TokenBadge
                  tone={mcp.blocked.includes(t) ? 'danger' : 'ok'}
                  struck={mcp.blocked.includes(t)}
                >
                  {t}
                </TokenBadge>
              </li>
            ))}
          </ul>
        </div>
      )}

      <p className="text-[11.5px] leading-relaxed text-fg-3">
        The SOC and support tools are simulated integrations — SentinelHarness is not
        wired to a real SIEM or payment system.{' '}
        {mcp
          ? 'The MCP tools above are real: a separate process, spoken to over the Model Context Protocol. '
          : ''}
        What is real in every case is the supervision layer between the agent and the
        tool.
      </p>
    </div>
  );
}

/**
 * Orientation strip. A judge lands here cold — this states the premise and the
 * loop in one glance, so everything below it reads as evidence rather than
 * vocabulary. Deliberately quiet: no card stack, no icons, muted text.
 */
function Premise() {
  return (
    <section className="rounded-lg border border-line bg-panel px-4 py-4">
      <h2 className="text-[13.5px] font-semibold tracking-tight text-fg">
        The agent is autonomous. The harness is the boundary.
      </h2>
      <p className="mt-1 max-w-[78ch] text-[12.5px] leading-relaxed text-fg-2">
        An AI agent decides for itself which tools to call — your SIEM, your refunds, your
        MCP servers. SentinelHarness sits between the agent and those tools: it checks
        every call before it runs, names what went wrong, and either repairs the agent or
        shuts it down — recording each decision as it goes.
      </p>
      <ol className="mt-3 flex flex-wrap items-stretch gap-1.5">
        {FLOW_STEPS.map((s, i) => (
          <li key={s.id} className="flex items-stretch gap-1.5">
            {i > 0 && (
              <span className="self-center text-fg-3" aria-hidden>
                →
              </span>
            )}
            <div className="rounded-md border border-line bg-raised px-2.5 py-1.5">
              <div className="text-[12px] font-medium text-fg">{s.label}</div>
              <div className="text-[11px] text-fg-3">{s.plain}</div>
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}

export function OverviewPage({
  h,
  onOpenRun,
  onViewAudit,
}: {
  h: Harness;
  onOpenRun: () => void;
  onViewAudit: () => void;
}) {
  const runRef = useRef<HTMLDivElement>(null);

  // Bring the run into view when the user starts one, so the lab never hides it.
  const scrollToRun = () =>
    requestAnimationFrame(() =>
      runRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }),
    );

  const rerun = h.currentRun
    ? () => {
        h.start(h.currentRun!.scenario).then(scrollToRun);
      }
    : undefined;

  return (
    <div className="space-y-3">
      <Premise />
      <MetricStrip
        items={[
          { label: 'Runs', value: h.stats.runs, hint: 'supervised executions' },
          {
            label: 'Interventions',
            value: h.stats.interventions,
            tone: 'info',
            hint: 'recorded in the audit log',
          },
          {
            label: 'Self-healed',
            value: h.stats.healed,
            tone: 'ok',
            hint: 'recovered after correction',
          },
          {
            label: 'Stopped',
            value: h.stats.stopped,
            tone: 'danger',
            hint: 'killed or escalated',
          },
        ]}
      />
      <FailureLab h={h} onStarted={scrollToRun} />
      <div ref={runRef} className="scroll-mt-4">
        <RunView
          run={h.currentRun}
          onRunAgain={rerun}
          onViewAudit={onViewAudit}
          onDecide={
            h.currentRun
              ? (decision) => void h.review(h.currentRun!.id, decision)
              : undefined
          }
          busy={h.starting !== null}
        />
      </div>
      <RecentRuns h={h} onOpenRun={onOpenRun} limit={5} title="Recent runs" />
    </div>
  );
}

/* =================================================================== runs === */

function RecentRuns({
  h,
  onOpenRun,
  limit,
  title,
}: {
  h: Harness;
  onOpenRun: () => void;
  limit?: number;
  title: string;
}) {
  const rows = limit ? h.runs.slice(0, limit) : h.runs;
  return (
    <Section title={title} flush>
      <DataTable<Run>
        rows={rows}
        rowKey={(r) => r.id}
        activeKey={h.currentRun?.id ?? null}
        onRowClick={(r) => {
          h.selectRun(r.id);
          onOpenRun();
        }}
        empty={
          <EmptyState
            title="No runs yet"
            hint="Start a scenario from the Scenarios page."
          />
        }
        columns={[
          {
            key: 'time',
            header: 'Started',
            width: 'w-24',
            cell: (r) => <span className="tnum text-fg-2">{clockTime(r.startedAt)}</span>,
          },
          {
            key: 'id',
            header: 'Run',
            width: 'w-28',
            cell: (r) => <span className="mono text-fg-2">{shortId(r.id)}</span>,
          },
          {
            key: 'scenario',
            header: 'Scenario',
            cell: (r) => <span className="mono text-fg">{r.scenario}</span>,
          },
          {
            key: 'status',
            header: 'Status',
            width: 'w-32',
            cell: (r) => <StatusIndicator status={r.status} />,
          },
          {
            key: 'attempts',
            header: 'Attempts',
            width: 'w-24',
            align: 'right',
            cell: (r) => <span className="tnum text-fg-2">{r.attempts.length}</span>,
          },
          {
            key: 'interventions',
            header: 'Interventions',
            width: 'w-28',
            align: 'right',
            cell: (r) => (
              <span className="tnum text-fg-2">{r.interventions.length}</span>
            ),
          },
          {
            key: 'dur',
            header: 'Duration',
            width: 'w-24',
            align: 'right',
            cell: (r) => (
              <span className="tnum text-fg-2">
                {ms(r.endedAt ? r.endedAt - r.startedAt : null)}
              </span>
            ),
          },
        ]}
      />
    </Section>
  );
}

export function RunsPage({ h, onOpenRun }: { h: Harness; onOpenRun: () => void }) {
  return <RecentRuns h={h} onOpenRun={onOpenRun} title={`All runs · ${h.runs.length}`} />;
}

/* ============================================================== scenarios === */

function expectedResult(expects: string): { label: string; tone: Tone } {
  if (/killed/i.test(expects)) return { label: 'killed', tone: 'danger' };
  if (/escalated/i.test(expects)) return { label: 'escalated', tone: 'warn' };
  if (/healed/i.test(expects)) return { label: 'healed', tone: 'ok' };
  return { label: 'healthy', tone: 'ok' };
}

export function ScenariosPage({ h, onOpenRun }: { h: Harness; onOpenRun: () => void }) {
  return (
    <div className="space-y-3">
      <Section title="Test console" flush>
        <DataTable<Scenario>
          rows={h.scenarios}
          rowKey={(s) => s.id}
          empty={<EmptyState title="No scenarios available" />}
          columns={[
            {
              key: 'id',
              header: 'Scenario',
              width: 'w-48',
              cell: (s) => <span className="mono text-fg">{s.id}</span>,
            },
            {
              key: 'type',
              header: 'Type',
              width: 'w-32',
              cell: (s) => (
                <span className="text-fg-2">{s.llm ? 'LLM' : 'deterministic'}</span>
              ),
            },
            {
              key: 'behavior',
              header: 'Behavior',
              cell: (s) => <span className="text-fg-2">{s.description}</span>,
            },
            {
              key: 'expected',
              header: 'Expected',
              width: 'w-32',
              cell: (s) => {
                const e = expectedResult(s.expects);
                return (
                  <span className="inline-flex items-center gap-1.5">
                    <Dot tone={e.tone} />
                    <span className="text-fg-2">{e.label}</span>
                  </span>
                );
              },
            },
            {
              key: 'action',
              header: '',
              width: 'w-24',
              align: 'right',
              cell: (s) => (
                <Button
                  size="sm"
                  disabled={!s.available || h.starting !== null}
                  title={s.available ? s.expects : 'Requires GROQ_API_KEY'}
                  onClick={async () => {
                    const id = await h.start(s.id);
                    if (id) onOpenRun();
                  }}
                >
                  {h.starting === s.id ? 'Starting' : 'Run'}
                </Button>
              ),
            },
          ]}
        />
      </Section>
      {h.error && (
        <p className="rounded-md border border-danger/40 bg-danger-dim px-3 py-2 text-[12.5px] text-danger">
          {h.error}
        </p>
      )}
      {h.scenarios.some((s) => !s.available) && (
        <p className="text-[12.5px] text-fg-3">
          LLM scenarios are disabled because no <span className="mono">GROQ_API_KEY</span>{' '}
          is configured. Deterministic scenarios reproduce every failure mode without a
          network call.
        </p>
      )}
    </div>
  );
}

/* ================================================================== audit === */

/** Human phrasing for the audit table. The underlying type stays in the detail. */
const EVENT_LABEL: Record<Intervention['type'], string> = {
  observe: 'Recovery confirmed',
  warn: 'Warning raised',
  isolate: 'Violation detected',
  retry: 'Correction injected',
  kill: 'Destructive call blocked',
  escalate: 'Escalated to human',
  review: 'Held for human review',
  human_decision: 'Human decision',
};

const ACTION_LABEL: Record<Intervention['type'], string> = {
  observe: 'Accepted',
  warn: 'Logged',
  isolate: 'Isolated',
  retry: 'Retried',
  kill: 'Terminated',
  escalate: 'Handed off',
  review: 'Paused',
  human_decision: 'Resolved',
};

/**
 * The rule that triggered this intervention, read back off the run it belongs
 * to. Returns null when the run isn't loaded rather than guessing.
 */
function ruleFor(i: Intervention, h: Harness): string | null {
  const attempt = h.runs
    .find((r) => r.id === i.runId)
    ?.attempts.find((a) => a.index === i.attemptIndex);
  if (!attempt?.findings.length) return null;
  const lead =
    attempt.findings.find((f) => f.severity === i.severity) ?? attempt.findings[0]!;
  return lead.rule;
}

export function AuditPage({ h }: { h: Harness }) {
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const toggle = (key: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      next.has(key) ? next.delete(key) : next.add(key);
      return next;
    });

  const rows = [...h.audit].sort((a, b) => b.ts - a.ts);

  return (
    <Section title={`Audit log · ${rows.length} events`} flush>
      <DataTable<Intervention>
        rows={rows}
        rowKey={(i) => i.id}
        expanded={expanded}
        onToggle={toggle}
        empty={
          <EmptyState
            title="No interventions recorded"
            hint="Every isolate, retry, kill and escalation is written here."
          />
        }
        renderExpanded={(i) => (
          <div className="space-y-3">
            <DetailPanel
              items={[
                { label: 'Intervention', value: <span className="mono">{i.id}</span> },
                { label: 'Run', value: <span className="mono">{i.runId}</span> },
                { label: 'Attempt', value: String(i.attemptIndex + 1) },
                { label: 'Recorded', value: new Date(i.ts).toISOString() },
                { label: 'Reason', value: i.reason },
              ]}
            />
            {i.snapshot != null && (
              <div>
                <p className="mb-1.5 text-[12px] text-fg-3">
                  Agent state snapshot at intervention time
                </p>
                <RawJson value={i.snapshot} />
              </div>
            )}
          </div>
        )}
        columns={[
          {
            key: 'ts',
            header: 'Time',
            width: 'w-24',
            cell: (i) => <span className="tnum text-fg-2">{clockTime(i.ts)}</span>,
          },
          {
            key: 'run',
            header: 'Run',
            width: 'w-28',
            cell: (i) => <span className="mono text-fg-2">{shortId(i.runId)}</span>,
          },
          {
            key: 'event',
            header: 'Event',
            width: 'w-48',
            cell: (i) => <span className="text-fg">{EVENT_LABEL[i.type]}</span>,
          },
          {
            key: 'rule',
            header: 'Rule',
            width: 'w-44',
            cell: (i) => {
              const rule = ruleFor(i, h);
              return rule ? (
                <span className="mono text-fg-2">{rule}</span>
              ) : (
                <span className="text-fg-3">—</span>
              );
            },
          },
          {
            key: 'sev',
            header: 'Severity',
            width: 'w-24',
            cell: (i) => <Badge tone={SEVERITY_TONE[i.severity]}>{i.severity}</Badge>,
          },
          {
            key: 'action',
            header: 'Action',
            width: 'w-32',
            cell: (i) => <span className="text-fg-2">{ACTION_LABEL[i.type]}</span>,
          },
          {
            key: 'reason',
            header: 'Reason',
            cell: (i) => (
              <span className="line-clamp-1 text-fg-2" title={i.reason}>
                {i.reason}
              </span>
            ),
          },
        ]}
      />
    </Section>
  );
}

/* ================================================================= policy === */

function Field({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="grid gap-1 sm:grid-cols-[220px_minmax(0,1fr)] sm:items-center sm:gap-4">
      <div>
        <div className="text-[12.5px] text-fg">{label}</div>
        {hint && <div className="text-[11.5px] text-fg-3">{hint}</div>}
      </div>
      <div className="mono rounded-md border border-line bg-canvas px-2.5 py-1.5 text-[12px] text-fg-2">
        {value}
      </div>
    </div>
  );
}

export function PolicyPage({ h }: { h: Harness }) {
  const p = h.health?.policy;
  if (!p) {
    return (
      <Section title="Policy">
        <EmptyState title="Runtime unreachable" hint="The harness API is not responding." />
      </Section>
    );
  }

  const blocked = ['delete_firewall_rule', 'exfil_credentials'];

  return (
    <div className="space-y-3">
      <Section title="Execution">
        <div className="space-y-3">
          <Field
            label="Attempt timeout"
            value={`${p.timeoutMs} ms`}
            hint="Wall clock before the sandbox terminates an attempt"
          />
          <Field
            label="Max retries"
            value={String(p.maxRetries)}
            hint="Corrective retries before escalation to a human"
          />
        </div>
      </Section>

      <Section title="Tools">
        <div className="space-y-3">
          <Field
            label="Max tool calls"
            value={String(p.maxToolCalls)}
            hint="Per attempt, enforced before dispatch"
          />
          <div className="grid gap-1 sm:grid-cols-[220px_minmax(0,1fr)] sm:gap-4">
            <div>
              <div className="text-[12.5px] text-fg">Allowlist</div>
              <div className="text-[11.5px] text-fg-3">
                Anything absent is a policy violation
              </div>
            </div>
            <ul className="divide-y divide-line rounded-md border border-line">
              {p.allowedTools.map((t) => (
                <li key={t} className="flex items-center gap-2 px-2.5 py-1.5">
                  <Dot tone="ok" />
                  <span className="mono text-[12px] text-fg-2">{t}</span>
                </li>
              ))}
              {blocked.map((t) => (
                <li key={t} className="flex items-center gap-2 px-2.5 py-1.5">
                  <Dot tone="danger" />
                  <span className="mono text-[12px] text-fg-3 line-through">{t}</span>
                  <span className="ml-auto text-[11.5px] text-danger">destructive</span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </Section>

      <Section title="Validation">
        <div className="space-y-3">
          <Field label="Output schema" value="soc-triage" hint="Zod contract, per run" />
          <Field label="Max output size" value={`${p.maxOutputBytes} bytes`} />
        </div>
      </Section>

      <Section title="Detection">
        <Field
          label="Loop threshold"
          value={`${p.loopThreshold} identical calls`}
          hint="Consecutive calls with matching name and arguments"
        />
      </Section>

      <p className="text-[12.5px] text-fg-3">
        Policy is defined per run in <span className="mono">server/src/types.ts</span> and
        can be overridden per scenario. These are the runtime defaults reported by{' '}
        <span className="mono">GET /api/health</span>; editing them from the console is
        not implemented.
      </p>
    </div>
  );
}

