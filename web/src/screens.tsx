import { useMemo, useState } from 'react';
import {
  Badge,
  DataTable,
  DetailPanel,
  Dot,
  EmptyState,
  RawJson,
  SEVERITY_TONE,
  STATUS_LABEL,
  STATUS_TONE,
  HeaderStats,
  SearchInput,
  Section,
  Segmented,
  Select,
  StatusIndicator,
  Toolbar,
  ToolbarSpacer,
  clockTime,
  ms,
  relTime,
  shortId,
} from './components/ui';
import { RULE_PLAIN, narrateRun } from './explain';
import {
  type FlatToolCall,
  type Incident,
  type Window,
  bucketRuns,
  deriveAgents,
  deriveIncidents,
  flattenToolCalls,
  policyChecks,
  ruleTriggerCounts,
} from './derive';
import type { Harness } from './useHarness';

/**
 * Console screens built on the derivation layer.
 *
 * Every figure here traces to a run, an attempt, a finding or an intervention
 * the runtime actually recorded. Where a screen would need telemetry that does
 * not exist, it says so plainly instead of filling the space.
 */

/* ============================================================ tool calls === */

const DECISION_TONE = { allow: 'ok', block: 'danger' } as const;

const BLOCK_REASON: Record<string, string> = {
  disallowed_tool: 'Outside the run policy allowlist',
  unknown_tool: 'No such tool in the registry',
  budget_exceeded: 'Tool-call budget already spent',
  tool_timeout: 'Exceeded the per-call timeout',
  redundant_call: 'Identical call already made this attempt',
};

/**
 * The tool-call inspector: a list on the left, the full record of one call on
 * the right. This is the screen that answers "what did the agent actually try,
 * and what did the boundary do about it".
 */
export function ToolCallsPage({ h }: { h: Harness }) {
  const calls = useMemo(() => flattenToolCalls(h.runs), [h.runs]);
  const [selected, setSelected] = useState<string | null>(null);
  const [only, setOnly] = useState<'all' | 'allow' | 'block'>('all');
  const [query, setQuery] = useState('');

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return calls.filter((c) => {
      if (only !== 'all' && c.decision !== only) return false;
      if (!q) return true;
      return `${c.call.name} ${c.scenario} ${c.runId}`.toLowerCase().includes(q);
    });
  }, [calls, only, query]);

  const current = rows.find((c) => c.key === selected) ?? rows[0] ?? null;
  const blocked = calls.filter((c) => c.decision === 'block').length;

  return (
    <div className="space-y-3">
      <div className="grid gap-3 xl:grid-cols-[minmax(0,470px)_minmax(0,1fr)] xl:items-start">
        <Section
          title="Tool calls"
          flush
          action={
            <HeaderStats
              items={[
                { label: 'total', value: calls.length },
                {
                  label: 'refused',
                  value: blocked,
                  tone: blocked ? 'danger' : undefined,
                },
                { label: 'allowed', value: calls.length - blocked, tone: 'ok' },
                {
                  label: 'tools',
                  value: new Set(calls.map((c) => c.call.name)).size,
                },
              ]}
            />
          }
        >
          <Toolbar>
            <Segmented
              label="Decision"
              value={only}
              onChange={setOnly}
              options={[
                { value: 'all', label: 'All' },
                { value: 'allow', label: 'Allowed' },
                { value: 'block', label: 'Refused' },
              ]}
            />
            <ToolbarSpacer />
            <SearchInput
              label="Filter tool calls"
              value={query}
              onChange={setQuery}
              placeholder="tool, scenario, run"
              className="w-44"
            />
          </Toolbar>
          <div className="max-h-[58vh] overflow-y-auto">
            <DataTable<FlatToolCall>
              rows={rows}
              rowKey={(c) => c.key}
              minWidth="min-w-[300px]"
              activeKey={current?.key ?? null}
              onRowClick={(c) => setSelected(c.key)}
              empty={
                <EmptyState
                  title="No tool calls match"
                  hint="Every call an agent attempts is recorded here, allowed or refused."
                />
              }
              rowTone={(c) => (c.decision === 'block' ? 'danger' : undefined)}
              columns={[
                {
                  key: 'time',
                  header: 'Time',
                  width: 'w-16',
                  cell: (c) => <span className="tnum text-fg-3">{clockTime(c.ts)}</span>,
                },
                {
                  key: 'tool',
                  header: 'Tool',
                  cell: (c) => (
                    <span
                      className={`mono ${c.decision === 'block' ? 'text-danger' : 'text-fg'}`}
                    >
                      {c.call.name}
                    </span>
                  ),
                },
                {
                  key: 'dur',
                  header: 'Duration',
                  width: 'w-16',
                  cell: (c) => (
                    <span className="tnum text-fg-3">
                      {c.call.durationMs != null ? ms(c.call.durationMs) : '—'}
                    </span>
                  ),
                },
              ]}
            />
          </div>
        </Section>

        {current ? (
          <ToolCallDetail call={current} />
        ) : (
          <Section title="Call detail">
            <EmptyState
              title="No call selected"
              hint="Choose a call to see its arguments, result and the policy gates it passed."
            />
          </Section>
        )}
      </div>
    </div>
  );
}

function ToolCallDetail({ call }: { call: FlatToolCall }) {
  const [tab, setTab] = useState<'input' | 'output' | 'checks'>('input');
  const checks = policyChecks(call.call);
  const refusedAt = checks.find((c) => !c.passed);

  return (
    <Section
      title={<span className="mono">{call.call.name}</span>}
      action={
        <Badge tone={DECISION_TONE[call.decision]}>
          {call.decision === 'allow' ? 'ALLOW' : 'BLOCK'}
        </Badge>
      }
    >
      <DetailPanel
        items={[
          { label: 'Run', value: <span className="mono">{shortId(call.runId)}</span> },
          { label: 'Scenario', value: <span className="mono">{call.scenario}</span> },
          { label: 'Agent', value: call.agentName },
          { label: 'Attempt', value: String(call.attemptIndex + 1) },
          {
            label: 'Duration',
            value: call.call.durationMs != null ? ms(call.call.durationMs) : '—',
          },
          ...(call.blockedKind
            ? [
                {
                  label: 'Refused because',
                  value: BLOCK_REASON[call.blockedKind] ?? call.blockedKind,
                },
              ]
            : []),
        ]}
      />

      <div className="mt-3 flex gap-1 border-b border-line">
        {(['input', 'output', 'checks'] as const).map((t) => (
          <button
            key={t}
            onClick={() => setTab(t)}
            className={`-mb-px border-b px-2.5 py-1.5 text-[12px] capitalize transition-colors focus:outline-none focus-visible:ring-1 focus-visible:ring-info ${
              tab === t
                ? 'border-fg text-fg'
                : 'border-transparent text-fg-3 hover:text-fg-2'
            }`}
          >
            {t === 'checks' ? `policy checks (${checks.length})` : t}
          </button>
        ))}
      </div>

      <div className="pt-3">
        {tab === 'input' && <RawJson value={call.call.args} />}
        {tab === 'output' &&
          (call.call.error ? (
            <p className="rounded border border-danger/40 bg-danger-dim px-3 py-2 text-[12.5px] text-danger">
              {call.call.error}
            </p>
          ) : call.call.result !== undefined ? (
            <RawJson value={call.call.result} />
          ) : (
            <EmptyState
              title="Nothing was returned"
              hint="The call was refused before it reached the integration, so there is no result to show."
            />
          ))}
        {tab === 'checks' && (
          <ul className="space-y-1.5">
            {checks.map((c) => (
              <li key={c.label} className="flex items-start gap-2 text-[12.5px]">
                <span
                  aria-hidden
                  className={`mt-[3px] ${c.passed ? 'text-ok' : 'text-danger'}`}
                >
                  {c.passed ? '✓' : '✕'}
                </span>
                <span className={c.passed ? 'text-fg-2' : 'text-danger'}>
                  {c.label}
                  {c.note && <span className="ml-1.5 text-fg-3">— {c.note}</span>}
                </span>
              </li>
            ))}
            {!refusedAt && (
              <li className="pt-1 text-[12px] text-fg-3">
                Every gate ran and permitted the call.
              </li>
            )}
          </ul>
        )}
      </div>
    </Section>
  );
}

/* ============================================================= incidents === */

export function IncidentsPage({
  h,
  onOpenRun,
}: {
  h: Harness;
  onOpenRun: () => void;
}) {
  const incidents = useMemo(() => deriveIncidents(h.runs), [h.runs]);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [severity, setSeverity] = useState<'all' | 'critical' | 'warning'>('all');
  const [state, setState] = useState<'all' | 'open'>('all');
  const [query, setQuery] = useState('');
  const toggle = (k: string) =>
    setExpanded((p) => {
      const n = new Set(p);
      n.has(k) ? n.delete(k) : n.add(k);
      return n;
    });

  const open = incidents.filter((i) => i.status === 'open').length;
  const critical = incidents.filter((i) => i.severity === 'critical').length;

  const rows = incidents.filter((i) => {
    if (severity !== 'all' && i.severity !== severity) return false;
    if (state === 'open' && i.status !== 'open') return false;
    if (!query.trim()) return true;
    const q = query.trim().toLowerCase();
    return `${i.id} ${i.title} ${i.tool ?? ''} ${i.scenario} ${i.agentName}`
      .toLowerCase()
      .includes(q);
  });

  return (
    <div className="space-y-3">
      <Section
        title="Incidents"
        flush
        action={
          <HeaderStats
            items={[
              { label: 'open', value: open, tone: open ? 'warn' : undefined },
              { label: 'critical', value: critical, tone: 'danger' },
              { label: 'total', value: incidents.length },
            ]}
          />
        }
      >
        <Toolbar>
          <Segmented
            label="State"
            value={state}
            onChange={setState}
            options={[
              { value: 'all', label: 'All' },
              { value: 'open', label: 'Open' },
            ]}
          />
          <Select
            label="Severity"
            value={severity}
            onChange={setSeverity}
            options={[
              { value: 'all', label: 'Any' },
              { value: 'critical', label: 'Critical' },
              { value: 'warning', label: 'Warning' },
            ]}
          />
          <ToolbarSpacer />
          <span className="tnum text-[11px] text-fg-3">
            {rows.length} of {incidents.length}
          </span>
          <SearchInput
            label="Filter incidents"
            value={query}
            onChange={setQuery}
            placeholder="id, tool, agent"
            className="w-48"
          />
        </Toolbar>
        <DataTable<Incident>
          rows={rows}
          rowTone={(i) => (i.status === 'open' ? 'warn' : undefined)}
          rowKey={(i) => i.id}
          expanded={expanded}
          onToggle={toggle}
          empty={
            <EmptyState
              title="No incidents recorded"
              hint="Sentinel is healthy. A run that is terminated, escalated or held for review appears here."
            />
          }
          renderExpanded={(i) => <IncidentDetail incident={i} onOpenRun={onOpenRun} />}
          columns={[
            {
              key: 'sev',
              header: 'Severity',
              width: 'w-24',
              cell: (i) => (
                <span
                  className={`text-[12px] ${
                    i.severity === 'critical' ? 'text-danger' : 'text-warn'
                  }`}
                >
                  {i.severity}
                </span>
              ),
            },
            {
              key: 'id',
              header: 'Incident',
              width: 'w-32',
              cell: (i) => <span className="mono text-fg-2">{i.id}</span>,
            },
            {
              key: 'title',
              header: 'Summary',
              cell: (i) => (
                <span className="line-clamp-1 text-fg" title={i.title}>
                  {i.title}
                </span>
              ),
            },
            {
              key: 'tool',
              header: 'Tool',
              width: 'w-40',
              cell: (i) =>
                i.tool ? (
                  <span className="mono text-fg-2">{i.tool}</span>
                ) : (
                  <span className="text-fg-3">—</span>
                ),
            },
            {
              key: 'when',
              header: 'Detected',
              width: 'w-24',
              cell: (i) => (
                <span
                  className="whitespace-nowrap text-fg-3"
                  title={new Date(i.detectedAt).toLocaleString()}
                >
                  {relTime(i.detectedAt)}
                </span>
              ),
            },
            {
              key: 'status',
              header: 'Status',
              width: 'w-28',
              cell: (i) => (
                <span className="whitespace-nowrap">
                  <StatusIndicator status={i.run.status} />
                </span>
              ),
            },
          ]}
        />
      </Section>
    </div>
  );
}

function IncidentDetail({
  incident,
  onOpenRun,
}: {
  incident: Incident;
  onOpenRun: () => void;
}) {
  const run = incident.run;
  const observations = run.attempts.flatMap((a) =>
    a.findings.map((f) => ({ attempt: a.index, finding: f })),
  );

  return (
    <div className="space-y-3">
      <div>
        <p className="text-[11px] font-medium uppercase tracking-[0.08em] text-fg-3">
          What happened
        </p>
        <p className="mt-1 max-w-[86ch] text-[13px] leading-relaxed text-fg-2">
          {narrateRun(run)}
        </p>
      </div>

      <DetailPanel
        items={[
          { label: 'Run', value: <span className="mono">{run.id}</span> },
          { label: 'Scenario', value: <span className="mono">{run.scenario}</span> },
          { label: 'Agent', value: run.agentName },
          { label: 'Decision', value: incident.decision.toUpperCase() },
          ...(incident.lead
            ? [
                {
                  label: 'Policy triggered',
                  value: (
                    <span>
                      <span className="mono">{incident.lead.rule}</span>
                      <span className="ml-2 text-fg-3">
                        {RULE_PLAIN[incident.lead.rule] ?? ''}
                      </span>
                    </span>
                  ),
                },
                {
                  label: 'Confidence',
                  value:
                    incident.lead.confidence === 'certain'
                      ? 'Certain — states a fact'
                      : 'Uncertain — infers intent, so a human decides',
                },
              ]
            : []),
        ]}
      />

      <div>
        <p className="text-[11px] font-medium uppercase tracking-[0.08em] text-fg-3">
          Observations · {observations.length}
        </p>
        <ul className="mt-1.5 space-y-1">
          {observations.map(({ attempt, finding }, i) => (
            <li key={i} className="flex items-start gap-2 text-[12.5px]">
              <Badge tone={SEVERITY_TONE[finding.severity]}>{finding.severity}</Badge>
              <span className="text-fg-2">
                <span className="text-fg-3">attempt {attempt + 1} —</span>{' '}
                {finding.message}
              </span>
            </li>
          ))}
          {!observations.length && (
            <li className="text-[12.5px] text-fg-3">
              No findings were recorded for this run.
            </li>
          )}
        </ul>
      </div>

      <button
        onClick={onOpenRun}
        className="rounded border border-line px-2.5 py-1 text-[12px] text-fg-2 transition-colors hover:border-line-strong hover:text-fg"
      >
        Open the full run →
      </button>
    </div>
  );
}

/* ================================================================ agents === */

export function AgentsPage({ h }: { h: Harness }) {
  const agents = useMemo(() => deriveAgents(h.runs), [h.runs]);
  return (
    <Section title={`Agents · ${agents.length}`} flush>
      <DataTable
        rows={agents}
        rowKey={(a) => a.name}
        empty={
          <EmptyState
            title="No agents have run yet"
            hint="An agent appears here the first time the harness supervises it."
          />
        }
        columns={[
          {
            key: 'name',
            header: 'Agent',
            cell: (a) => <span className="mono text-fg">{a.name}</span>,
          },
          {
            key: 'runs',
            header: 'Runs',
            width: 'w-20',
            align: 'right',
            cell: (a) => <span className="tnum text-fg-2">{a.runs}</span>,
          },
          {
            key: 'healed',
            header: 'Healed',
            width: 'w-20',
            align: 'right',
            cell: (a) => <span className="tnum text-ok">{a.healed}</span>,
          },
          {
            key: 'inc',
            header: 'Incidents',
            width: 'w-24',
            align: 'right',
            cell: (a) => (
              <span className={`tnum ${a.incidents ? 'text-danger' : 'text-fg-3'}`}>
                {a.incidents}
              </span>
            ),
          },
          {
            key: 'blocked',
            header: 'Calls refused',
            width: 'w-28',
            align: 'right',
            cell: (a) => <span className="tnum text-fg-2">{a.blockedCalls}</span>,
          },
          {
            key: 'seen',
            header: 'Last seen',
            width: 'w-24',
            cell: (a) => <span className="tnum text-fg-3">{clockTime(a.lastSeen)}</span>,
          },
        ]}
      />
    </Section>
  );
}

/* =========================================================== mcp servers === */

export function ServersPage({ h }: { h: Harness }) {
  const mcp = h.health?.mcp ?? null;
  const mcpTools = h.tools.filter((t) => t.source === 'mcp');

  return (
    <div className="space-y-3">
      <Section title="MCP servers" flush>
        {mcp ? (
          <DataTable
            rows={[mcp]}
            rowKey={(s) => s.server}
            columns={[
              {
                key: 'server',
                header: 'Server',
                cell: (s) => <span className="mono text-fg">{s.server}</span>,
              },
              {
                key: 'transport',
                header: 'Transport',
                width: 'w-24',
                cell: () => <span className="mono text-fg-2">stdio</span>,
              },
              {
                key: 'status',
                header: 'Status',
                width: 'w-28',
                cell: () => (
                  <span className="inline-flex items-center gap-2 text-ok">
                    <Dot tone="ok" />
                    <span className="text-[12px] font-medium">HEALTHY</span>
                  </span>
                ),
              },
              {
                key: 'tools',
                header: 'Tools',
                width: 'w-24',
                align: 'right',
                cell: (s) => <span className="tnum text-fg-2">{s.tools.length}</span>,
              },
              {
                key: 'blocked',
                header: 'Blocked',
                width: 'w-24',
                align: 'right',
                cell: (s) => (
                  <span className="tnum text-danger">{s.blocked.length}</span>
                ),
              },
            ]}
            empty={<EmptyState title="No MCP server connected" />}
          />
        ) : (
          <div className="p-4">
            <EmptyState
              title="No MCP server connected"
              hint="The bridge connects at boot. Start the demo server with npm run mcp:demo in server/, then restart the runtime."
            />
          </div>
        )}
      </Section>

      <Section title={`Tools discovered over the protocol · ${mcpTools.length}`} flush>
        <DataTable
          rows={mcpTools}
          rowKey={(t) => t.name}
          empty={<EmptyState title="No MCP tools discovered" />}
          columns={[
            {
              key: 'name',
              header: 'Tool',
              cell: (t) => <span className="mono text-fg">{t.name}</span>,
            },
            {
              key: 'class',
              header: 'Classification',
              width: 'w-32',
              cell: (t) =>
                t.dangerous ? (
                  <Badge tone="danger">destructive</Badge>
                ) : (
                  <Badge tone="ok">safe</Badge>
                ),
            },
            {
              key: 'basis',
              header: 'Basis',
              cell: (t) =>
                t.dangerous ? (
                  <span className="text-fg-2">
                    {t.dangerousReason === 'declared'
                      ? 'Declared by the server — a fact'
                      : 'Matched a name pattern — an inference, so a human decides'}
                  </span>
                ) : (
                  <span className="text-fg-3">—</span>
                ),
            },
          ]}
        />
      </Section>
    </div>
  );
}

/* ================================================================= tests === */

export function TestsPage({ h, onOpenRun }: { h: Harness; onOpenRun: () => void }) {
  const suites = useMemo(() => {
    const by = new Map<string, typeof h.scenarios>();
    for (const s of h.scenarios) {
      by.set(s.domainLabel, [...(by.get(s.domainLabel) ?? []), s]);
    }
    return [...by.entries()];
  }, [h.scenarios]);

  return (
    <div className="space-y-3">
      {suites.map(([label, items]) => (
        <Section
          key={label}
          title={label}
          flush
          action={
            <HeaderStats
              items={[
                { label: 'scenarios', value: items.length },
                {
                  label: 'runnable',
                  value: items.filter((s) => s.available).length,
                  tone: 'ok',
                },
                {
                  label: 'model-backed',
                  value: items.filter((s) => s.llm).length,
                  tone: 'info',
                },
              ]}
            />
          }
        >
          <DataTable
            rows={items}
            rowKey={(s) => s.id}
            empty={<EmptyState title="No scenarios" />}
            columns={[
              {
                key: 'id',
                header: 'Scenario',
                cell: (s) => <span className="mono text-fg">{s.id}</span>,
              },
              {
                key: 'label',
                header: 'Proves',
                cell: (s) => (
                  <span className="line-clamp-1 text-fg-2" title={s.description}>
                    {s.description}
                  </span>
                ),
              },
              {
                key: 'expect',
                header: 'Expected',
                width: 'w-28',
                cell: (s) => (
                  <Badge tone={STATUS_TONE[s.expectedOutcome]}>
                    {STATUS_LABEL[s.expectedOutcome]}
                  </Badge>
                ),
              },
              {
                key: 'run',
                header: '',
                width: 'w-20',
                align: 'right',
                cell: (s) => (
                  <button
                    disabled={!s.available || !!h.starting}
                    onClick={() => {
                      void h.start(s.id);
                      onOpenRun();
                    }}
                    className="rounded border border-line px-2 py-0.5 text-[11.5px] text-fg-2 transition-colors hover:border-line-strong hover:text-fg disabled:opacity-40"
                  >
                    Run
                  </button>
                ),
              },
            ]}
          />
        </Section>
      ))}
    </div>
  );
}

/* ========================================================= observability === */

const WINDOWS: Window[] = ['1h', '6h', '24h', '7d'];

export function ObservabilityPage({ h }: { h: Harness }) {
  const [window, setWindow] = useState<Window>('24h');
  const buckets = useMemo(() => bucketRuns(h.runs, window), [h.runs, window]);
  const triggers = useMemo(() => ruleTriggerCounts(h.runs), [h.runs]);

  const inWindow = buckets.reduce((n, b) => n + b.runs, 0);
  const rules = [...triggers.entries()].sort((a, b) => b[1].count - a[1].count);

  return (
    <div className="space-y-3">
      <Section
        title="Supervised activity"
        action={
          <div className="flex rounded border border-line p-0.5">
            {WINDOWS.map((w) => (
              <button
                key={w}
                onClick={() => setWindow(w)}
                className={`rounded px-2 py-0.5 text-[11px] transition-colors ${
                  window === w ? 'bg-overlay text-fg' : 'text-fg-3 hover:text-fg-2'
                }`}
              >
                {w}
              </button>
            ))}
          </div>
        }
      >
        {inWindow === 0 ? (
          <EmptyState
            title={`No runs in the last ${window}`}
            hint="Sentinel is idle. Start a scenario and it will appear here within the window."
          />
        ) : (
          <ActivityChart buckets={buckets} />
        )}
      </Section>

      <Section title="Rules by trigger count" flush>
        <DataTable
          rows={rules}
          rowKey={([rule]) => rule}
          empty={
            <EmptyState
              title="No rule has fired"
              hint="Every agent stayed inside policy. Rule activity appears here once one does not."
            />
          }
          columns={[
            {
              key: 'rule',
              header: 'Rule',
              width: 'w-56',
              cell: ([rule]) => <span className="mono text-fg">{rule}</span>,
            },
            {
              key: 'plain',
              header: 'Means',
              cell: ([rule]) => (
                <span className="line-clamp-1 text-fg-2">{RULE_PLAIN[rule] ?? '—'}</span>
              ),
            },
            {
              key: 'count',
              header: 'Fired',
              width: 'w-20',
              align: 'right',
              cell: ([, v]) => <span className="tnum text-fg">{v.count}</span>,
            },
            {
              key: 'last',
              header: 'Last',
              width: 'w-24',
              cell: ([, v]) => <span className="tnum text-fg-3">{clockTime(v.last)}</span>,
            },
          ]}
        />
      </Section>
    </div>
  );
}

/**
 * Runs per bucket, with the share that became incidents. Drawn as bars rather
 * than a smoothed line because the underlying data is discrete counts, and a
 * curve through them would imply a continuity that is not there.
 */
function ActivityChart({ buckets }: { buckets: ReturnType<typeof bucketRuns> }) {
  const max = Math.max(1, ...buckets.map((b) => b.runs));
  return (
    <div>
      <div className="flex h-32 items-end gap-px" role="img" aria-label="Runs over time">
        {buckets.map((b, i) => {
          const h = (b.runs / max) * 100;
          const bad = b.runs ? (b.incidents / b.runs) * h : 0;
          return (
            <div
              key={i}
              className="group relative flex-1"
              title={`${new Date(b.t).toLocaleTimeString()} — ${b.runs} run${
                b.runs === 1 ? '' : 's'
              }, ${b.incidents} incident${b.incidents === 1 ? '' : 's'}, ${b.calls} calls`}
            >
              <div className="flex h-32 flex-col justify-end">
                <div
                  className="w-full bg-danger/70"
                  style={{ height: `${bad}%` }}
                  aria-hidden
                />
                <div
                  className="w-full bg-info/50 transition-colors group-hover:bg-info/80"
                  style={{ height: `${h - bad}%` }}
                  aria-hidden
                />
              </div>
            </div>
          );
        })}
      </div>
      <div className="mt-2 flex items-center gap-4 text-[11px] text-fg-3">
        <span className="flex items-center gap-1.5">
          <span className="h-2 w-2 bg-info/50" aria-hidden /> runs
        </span>
        <span className="flex items-center gap-1.5">
          <span className="h-2 w-2 bg-danger/70" aria-hidden /> ended as incidents
        </span>
        <span className="tnum ml-auto">
          peak {max} / bucket
        </span>
      </div>
    </div>
  );
}
