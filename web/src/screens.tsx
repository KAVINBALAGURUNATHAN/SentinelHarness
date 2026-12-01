import { useMemo, useState } from 'react';
import {
  Badge,
  Button,
  DataTable,
  DetailPanel,
  Dot,
  EmptyState,
  RawJson,
  SEVERITY_TONE,
  STATUS_LABEL,
  STATUS_TONE,
  HeaderStats,
  PageHeader,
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
import { INTERVENTION_PLAIN, RULE_PLAIN, narrateRun } from './explain';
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
import { useUrlState } from './useUrlState';

/**
 * Console screens built on the derivation layer.
 *
 * Every figure here traces to a run, an attempt, a finding or an intervention
 * the runtime actually recorded. Where a screen would need telemetry that does
 * not exist, it says so plainly instead of filling the space.
 */

/* ============================================================ tool calls === */

const DECISION_TONE = { allow: 'ok', block: 'danger' } as const;

/** Run outcomes meaning the harness stopped or paused the agent. */
const STOPPED_RUN: string[] = ['killed', 'escalated', 'review'];

const BLOCK_REASON: Record<string, string> = {
  disallowed_tool: 'Outside the run policy allowlist',
  unknown_tool: 'No such tool in the registry',
  budget_exceeded: 'Tool-call budget already spent',
  tool_timeout: 'Exceeded the per-call timeout',
  redundant_call: 'Identical call already made this attempt',
  invalid_args: 'Arguments did not match the tool schema',
  approval_required: 'Irreversible — held until a person approves it',
  awaiting_approval: 'Run paused awaiting approval of an earlier call',
};

/** Gloss for the run-level decision identifier shown in incident detail. */
const DECISION_PLAIN: Record<string, string> = {
  continue: 'Accepted the run without stopping it.',
  heal: 'Corrected the agent and retried; the retry passed.',
  kill: INTERVENTION_PLAIN.kill!,
  escalate: INTERVENTION_PLAIN.escalate!,
  review: INTERVENTION_PLAIN.review!,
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
                { label: 'refused', value: blocked },
                { label: 'allowed', value: calls.length - blocked },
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
                    <span className="inline-flex min-w-0 items-center gap-2">
                      <span className="inline-flex w-1.5 shrink-0">
                        {c.decision === 'block' && <Dot tone="danger" />}
                      </span>
                      <span className="mono truncate text-fg">{c.call.name}</span>
                      {c.decision === 'block' && (
                        <span className="shrink-0 text-[12.5px] text-fg-3">refused</span>
                      )}
                    </span>
                  ),
                },
                {
                  key: 'dur',
                  header: 'Duration',
                  width: 'w-20',
                  align: 'right',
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
            <p className="text-[13px] text-fg-3">
              Choose a call to see its arguments, result and the policy gates it passed.
            </p>
          </Section>
        )}
      </div>
    </div>
  );
}

function ToolCallDetail({ call }: { call: FlatToolCall }) {
  const [tab, setTab] = useState<'input' | 'output' | 'checks'>('input');
  const checks = policyChecks(call.call);
  const refusedAt = checks.find((c) => c.status === 'failed');

  return (
    <Section
      title={<span className="mono">{call.call.name}</span>}
      action={
        <Badge tone={DECISION_TONE[call.decision]}>
          {call.decision === 'allow' ? 'Allowed' : 'Refused'}
        </Badge>
      }
    >
      <DetailPanel
        items={[
          {
            label: 'Run',
            value: (
              <span className="flex flex-wrap items-center gap-x-2">
                <span className="mono">{shortId(call.runId)}</span>
                <StatusIndicator status={call.runStatus} />
              </span>
            ),
          },
          { label: 'Scenario', value: <span className="mono">{call.scenario}</span> },
          { label: 'Agent', value: call.agentName },
          {
            label: 'Call',
            value: `${call.positionInRun} of ${call.callsInRun} in this run · attempt ${
              call.attemptIndex + 1
            }`,
          },
          {
            label: 'Duration',
            value: (
              <span className="tnum">
                {call.call.durationMs != null ? ms(call.call.durationMs) : '—'}
              </span>
            ),
          },
          ...(call.blockedKind
            ? [
                {
                  label: 'Refused because',
                  value: (
                    <span>
                      <span className="mono text-fg">{call.blockedKind}</span>
                      {BLOCK_REASON[call.blockedKind] && (
                        <span className="ml-2 text-fg-3">
                          {BLOCK_REASON[call.blockedKind]}
                        </span>
                      )}
                    </span>
                  ),
                },
              ]
            : []),
        ]}
      />

      {/* An allowed call inside a run that was stopped is the most confusing
          thing this screen can show — scenario `sim_disallowed` beside ALLOW
          and five green ticks. Say it outright rather than leaving the reader
          to reconcile the two. */}
      {call.decision === 'allow' && STOPPED_RUN.includes(call.runStatus) && (
        <p className="mt-3 flex items-baseline gap-2 rounded border border-line bg-raised px-3 py-2 text-[13px] leading-relaxed text-fg-2">
          <span className="relative top-[-1px] inline-flex shrink-0">
            <Dot tone="warn" />
          </span>
          <span>
          This call was permitted — every gate ran and passed. The run was{' '}
          {call.runStatus === 'review' ? 'held for review' : call.runStatus} because of a{' '}
          <strong className="font-medium text-fg">different call</strong> in the same run.
          </span>
        </p>
      )}

      <div className="mt-3 flex gap-1 border-b border-line">
        {(['input', 'output', 'checks'] as const).map((t) => (
          <button
            key={t}
            onClick={() => setTab(t)}
            className={`-mb-px border-b px-2.5 py-1.5 text-[13px] transition-colors focus:outline-none focus-visible:ring-1 focus-visible:ring-info ${
              tab === t
                ? 'border-fg text-fg'
                : 'border-transparent text-fg-3 hover:text-fg-2'
            }`}
          >
            {t === 'checks'
              ? `Policy checks (${checks.length})`
              : t === 'input'
                ? 'Input'
                : 'Output'}
          </button>
        ))}
      </div>

      <div className="pt-3">
        {tab === 'input' && <RawJson value={call.call.args} />}
        {tab === 'output' &&
          (call.call.error ? (
            <p className="flex items-baseline gap-2 rounded border border-line bg-raised px-3 py-2 text-[13.5px] text-fg-2">
              <span className="relative top-[-1px] inline-flex shrink-0">
                <Dot tone="danger" />
              </span>
              {call.call.error}
            </p>
          ) : call.call.result !== undefined ? (
            <RawJson value={call.call.result} />
          ) : (
            <p className="text-[13px] text-fg-3">
              Nothing was returned. The call was refused before it reached the
              integration, so there is no result to show.
            </p>
          ))}
        {tab === 'checks' && (
          <ul className="divide-y divide-line/60 rounded border border-line">
            {checks.map((c) => {
              const body = {
                passed: 'text-fg-2',
                failed: 'text-fg',
                skipped: 'text-fg-3',
              }[c.status];
              return (
                <li key={c.label} className="flex items-start gap-2.5 px-3 py-1.5 text-[13.5px]">
                  <span aria-hidden className="mt-[7px] inline-flex w-2 shrink-0 justify-center">
                    {c.status === 'skipped' ? (
                      <span className="h-2 w-2 rounded-full border border-fg-3/70" />
                    ) : (
                      <Dot tone={c.status === 'passed' ? 'ok' : 'danger'} />
                    )}
                  </span>
                  <span className={`${body} min-w-0`}>
                    {c.status === 'skipped' ? (
                      <>
                        Not evaluated
                        <span className="text-fg-3"> · {c.label}</span>
                      </>
                    ) : (
                      c.label
                    )}
                    {c.note && (
                      <span className="block text-[12.5px] text-fg-3">{c.note}</span>
                    )}
                  </span>
                  <span className="ml-auto shrink-0 text-[12.5px] text-fg-3">{c.status}</span>
                </li>
              );
            })}
            {!refusedAt && (
              <li className="px-3 py-1.5 text-[13px] text-fg-3">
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

/**
 * Needs review — every run Sentinel stopped or paused, newest first.
 *
 * Rows are derived from the loaded page of runs, so every count that describes
 * the rows says it covers that page. The store-wide number of runs awaiting
 * review comes from /api/stats and is labelled as the total; the two are never
 * presented as the same population.
 */
export function IncidentsPage({
  h,
  onOpenRun,
}: {
  h: Harness;
  onOpenRun: (id: string) => void;
}) {
  const incidents = useMemo(() => deriveIncidents(h.runs), [h.runs]);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  // Filters live in the URL so a view can be linked to, not just described.
  const [severity, setSeverity] = useUrlState<'all' | 'critical' | 'warning'>(
    'severity',
    'all',
    ['all', 'critical', 'warning'] as const,
  );
  const [state, setState] = useUrlState<'all' | 'open'>('state', 'all', [
    'all',
    'open',
  ] as const);
  const [query, setQuery] = useUrlState<string>('q', '');
  const toggle = (k: string) =>
    setExpanded((p) => {
      const n = new Set(p);
      n.has(k) ? n.delete(k) : n.add(k);
      return n;
    });

  const openLoaded = incidents.filter((i) => i.status === 'open').length;
  const openTotal = h.stats.lifetime ? h.stats.review : null;
  const scope = `${h.runs.length} most recent runs`;

  const rows = incidents
    .filter((i) => {
      if (severity !== 'all' && i.severity !== severity) return false;
      if (state === 'open' && i.status !== 'open') return false;
      if (!query.trim()) return true;
      const q = query.trim().toLowerCase();
      return `${i.id} ${i.title} ${i.tool ?? ''} ${i.scenario} ${i.agentName}`
        .toLowerCase()
        .includes(q);
    })
    // Runs waiting on a person lead: they are what this page is named for.
    .sort(
      (a, b) =>
        Number(b.status === 'open') - Number(a.status === 'open') ||
        b.detectedAt - a.detectedAt,
    );

  const filtered = severity !== 'all' || state !== 'all' || query.trim() !== '';

  return (
    <div className="space-y-4">
      <PageHeader
        title="Needs review"
        description="Runs Sentinel stopped or paused. Those awaiting review were blocked on an ambiguous call and are waiting for a person to allow, deny or escalate."
        aside={
          openTotal !== null && (
            <span className="flex items-center gap-2" data-testid="review-total">
              <Dot tone={openTotal ? 'warn' : 'neutral'} />
              <span>
                <span className="tnum font-medium text-fg">{openTotal.toLocaleString()}</span>{' '}
                awaiting review across all runs
              </span>
            </span>
          )
        }
      />

      <Section
        title={`Stopped or paused · in the ${scope}`}
        flush
        action={
          <HeaderStats
            items={[
              { label: 'awaiting review', value: openLoaded },
              { label: 'stopped or paused', value: incidents.length },
            ]}
          />
        }
      >
        <Toolbar>
          <Segmented
            label="Show"
            testId="filter-state"
            value={state}
            onChange={setState}
            options={[
              { value: 'all', label: 'All' },
              { value: 'open', label: 'Awaiting review' },
            ]}
          />
          <Select
            label="Severity"
            testId="filter-severity"
            value={severity}
            onChange={setSeverity}
            options={[
              { value: 'all', label: 'Any' },
              { value: 'critical', label: 'Critical' },
              { value: 'warning', label: 'Warning' },
            ]}
          />
          <ToolbarSpacer />
          <span data-testid="incident-count" className="tnum text-[12px] text-fg-3">
            {rows.length} of {incidents.length}
          </span>
          <SearchInput
            label="Filter"
            testId="search-input"
            value={query}
            onChange={setQuery}
            placeholder="Tool, scenario or id"
            className="w-48"
          />
        </Toolbar>

        {openTotal !== null && openTotal > openLoaded && (
          <p className="border-b border-line px-4 py-2 text-[12.5px] text-fg-3">
            {openLoaded} of the {openTotal.toLocaleString()} runs awaiting review are in the{' '}
            {scope}; the rest are older and not listed here.
          </p>
        )}

        <DataTable<Incident>
          rows={rows}
          testId="incident"
          rowKey={(i) => i.id}
          expanded={expanded}
          onToggle={toggle}
          empty={
            filtered ? (
              <EmptyState
                title="No incidents match this filter"
                hint={`Searched the stopped or paused runs in the ${scope}. Clear the filter to see them all.`}
              />
            ) : (
              <EmptyState
                title="No incidents in the recent runs"
                hint="When Sentinel stops or pauses a run it appears here. To see one, run “Ambiguous action — a person decides” from Try it on the Overview."
              />
            )
          }
          renderExpanded={(i) => <IncidentDetail incident={i} onOpenRun={onOpenRun} />}
          columns={[
            {
              key: 'sev',
              header: 'Severity',
              width: 'w-24',
              cell: (i) => (
                <Badge tone={i.severity === 'critical' ? 'danger' : 'warn'}>
                  {i.severity}
                </Badge>
              ),
            },
            {
              key: 'id',
              header: 'ID',
              width: 'w-32',
              cell: (i) => <span className="mono text-fg-3">{i.id}</span>,
            },
            {
              key: 'title',
              header: 'What happened',
              cell: (i) => (
                <span className="line-clamp-1 text-fg" title={i.title}>
                  {i.title}
                </span>
              ),
            },
            {
              key: 'tool',
              header: 'Tool the agent tried',
              width: 'w-48',
              cell: (i) =>
                i.tool ? (
                  <span className="mono text-fg-2">{i.tool}</span>
                ) : (
                  <span className="text-fg-3">—</span>
                ),
            },
            {
              key: 'when',
              header: 'When',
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
              header: 'Outcome',
              width: 'w-36',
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
  onOpenRun: (id: string) => void;
}) {
  const run = incident.run;
  const observations = run.attempts.flatMap((a) =>
    a.findings.map((f) => ({ attempt: a.index, finding: f })),
  );

  return (
    <div className="space-y-3">
      <div>
        <h4 className="text-[13px] font-medium text-fg-2">What happened</h4>
        <p className="mt-0.5 max-w-[86ch] text-[14px] leading-relaxed text-fg-2">
          {narrateRun(run)}
        </p>
      </div>

      <DetailPanel
        items={[
          { label: 'Run', value: <span className="mono">{run.id}</span> },
          { label: 'Scenario', value: <span className="mono">{run.scenario}</span> },
          { label: 'Agent', value: run.agentName },
          {
            label: 'Decision',
            value: (
              <span>
                <span className="mono text-fg">{incident.decision}</span>
                {DECISION_PLAIN[incident.decision] && (
                  <span className="ml-2 text-fg-3">
                    {DECISION_PLAIN[incident.decision]}
                  </span>
                )}
              </span>
            ),
          },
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
        <h4 className="text-[13px] font-medium text-fg-2">
          Observations · {observations.length}
        </h4>
        <ul className="mt-1 max-w-[120ch] divide-y divide-line/60 rounded border border-line">
          {observations.map(({ attempt, finding }, i) => (
            <li
              key={i}
              className="grid grid-cols-[72px_80px_180px_minmax(0,1fr)] items-baseline gap-3 px-3 py-1.5 text-[13.5px]"
            >
              <Badge tone={SEVERITY_TONE[finding.severity]}>{finding.severity}</Badge>
              <span className="tnum text-[13px] text-fg-3">attempt {attempt + 1}</span>
              <span className="mono truncate text-[13px] text-fg">{finding.rule}</span>
              <span className="text-fg-2">{finding.message}</span>
            </li>
          ))}
          {!observations.length && (
            <li className="px-3 py-1.5 text-[13.5px] text-fg-3">
              No findings were recorded for this run.
            </li>
          )}
        </ul>
      </div>

      <button
        onClick={() => onOpenRun(run.id)}
        className="rounded border border-line px-2.5 py-1 text-[13px] text-fg-2 transition-colors hover:border-line-strong hover:text-fg"
      >
        {run.status === 'review' ? 'Open the run to decide' : 'Open the full run'}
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
            cell: (a) => <span className="tnum text-fg-2">{a.healed}</span>,
          },
          {
            key: 'inc',
            header: 'Incidents',
            width: 'w-24',
            align: 'right',
            cell: (a) => (
              <span className={`tnum ${a.incidents ? 'text-fg' : 'text-fg-3'}`}>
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

/**
 * MCP servers.
 *
 * One panel, not two. The previous version split a server and the tools it
 * exposes across separate tables, which left a five-column header stretched
 * over a single row and a page that was mostly empty. A server *is* its tools;
 * the connection facts belong in the header of the list they describe.
 */
export function ServersPage({ h }: { h: Harness }) {
  const mcp = h.health?.mcp ?? null;
  const tools = h.tools.filter((t) => t.source === 'mcp');
  const blocked = tools.filter((t) => t.dangerous).length;

  if (!mcp) {
    return (
      <Section title="MCP servers">
        <EmptyState
          title="No MCP server connected"
          hint="The bridge connects at boot. Start the demo server with npm run mcp:demo in server/, then restart the runtime."
        />
      </Section>
    );
  }

  return (
    <div className="space-y-3">
      <Section
        title={
          <>
            <span className="mono">{mcp.server}</span>
            <span className="font-normal">
              <Badge tone="ok">connected</Badge>
            </span>
          </>
        }
        action={
          <HeaderStats
            items={[
              { label: 'tools', value: tools.length },
              { label: 'blocked', value: blocked },
            ]}
          />
        }
        flush
      >
        <Toolbar>
          <span className="mr-4 text-[12.5px] text-fg-3">
            Transport <span className="mono text-fg-2">stdio</span>
          </span>
          <span className="text-[12.5px] text-fg-3">
            Discovered <span className="text-fg-2">at boot</span>
          </span>
          <ToolbarSpacer />
          <span className="text-[12.5px] text-fg-3">
            Governed by the same sandbox as local tools
          </span>
        </Toolbar>

        <DataTable
          rows={tools}
          rowKey={(t) => t.name}
          empty={<EmptyState title="The server exposed no tools" />}
          columns={[
            {
              key: 'name',
              header: 'Tool',
              width: 'w-56',
              cell: (t) => <span className="mono text-fg">{t.name}</span>,
            },
            {
              key: 'class',
              header: 'Classification',
              width: 'w-32',
              cell: (t) =>
                t.dangerous ? (
                  <Badge tone={t.dangerousReason === 'declared' ? 'danger' : 'warn'}>
                    destructive
                  </Badge>
                ) : (
                  <span className="text-[13px] text-fg-3">safe</span>
                ),
            },
            {
              key: 'basis',
              header: 'On what basis',
              cell: (t) => {
                if (!t.dangerous) return <span className="text-fg-3">—</span>;
                const declared = t.dangerousReason === 'declared';
                return (
                  <span className="text-fg-2">
                    {declared
                      ? 'Declared by the server — a fact'
                      : 'Name pattern only — a guess, so a human decides'}
                  </span>
                );
              },
            },
          ]}
        />
      </Section>

      <p className="px-1 text-[12.5px] leading-relaxed text-fg-3">
        These tools live in a separate process and are reached over the Model Context
        Protocol. The harness discovers them at boot and applies the same allowlist,
        budgets and rules it applies to local tools — the two are indistinguishable once
        past the sandbox.
      </p>
    </div>
  );
}

/* ================================================================= tests === */

export function TestsPage({
  h,
  onOpenRun,
}: {
  h: Harness;
  onOpenRun: (id: string) => void;
}) {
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
                },
                {
                  label: 'model-backed',
                  value: items.filter((s) => s.llm).length,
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
                  <Button
                    size="sm"
                    disabled={!s.available || !!h.starting}
                    onClick={() => {
                      void h.start(s.id).then((id) => id && onOpenRun(id));
                    }}
                  >
                    Run
                  </Button>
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
          <Segmented<Window>
            label="Window"
            value={window}
            onChange={setWindow}
            options={WINDOWS.map((w) => ({ value: w, label: w }))}
          />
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
 * Throughput against escalation over the window.
 *
 * Two stacked areas from one dataset: total supervised runs, and the share of
 * them that ended as incidents. Drawn as SVG paths rather than pulling in a
 * charting library — the shape is a monotone area over ~32 evenly spaced
 * buckets, which is a `d` string, not a dependency.
 *
 * Smoothing is deliberately mild. These are discrete counts, and a heavily
 * curved spline through them implies a continuity the data does not have.
 */
function ActivityChart({ buckets }: { buckets: ReturnType<typeof bucketRuns> }) {
  const W = 1000;
  const H = 160;
  const max = Math.max(1, ...buckets.map((b) => b.runs));
  const step = W / Math.max(1, buckets.length - 1);
  const y = (v: number) => H - (v / max) * (H - 8);

  const path = (pick: (b: (typeof buckets)[number]) => number) => {
    const pts = buckets.map((b, i) => [i * step, y(pick(b))] as const);
    let d = `M ${pts[0]![0]} ${pts[0]![1]}`;
    for (let i = 1; i < pts.length; i++) {
      const [x0, y0] = pts[i - 1]!;
      const [x1, y1] = pts[i]!;
      const cx = (x0 + x1) / 2;
      d += ` C ${cx} ${y0}, ${cx} ${y1}, ${x1} ${y1}`;
    }
    return d;
  };

  const area = (d: string) => `${d} L ${W} ${H} L 0 ${H} Z`;
  const runsLine = path((b) => b.runs);
  const incLine = path((b) => b.incidents);
  const peak = buckets.reduce((a, b) => (b.runs > a.runs ? b : a), buckets[0]!);

  return (
    <div>
      <div className="relative">
        <svg
          viewBox={`0 0 ${W} ${H}`}
          preserveAspectRatio="none"
          className="h-40 w-full"
          role="img"
          aria-label={`Supervised runs over time, peaking at ${max} per bucket`}
        >
          {/* Faint reference lines at quarter, half and three-quarter peak. */}
          {[0.25, 0.5, 0.75].map((f) => (
            <line
              key={f}
              x1="0"
              x2={W}
              y1={y(max * f)}
              y2={y(max * f)}
              stroke="currentColor"
              className="text-line"
              strokeWidth="1"
              vectorEffect="non-scaling-stroke"
            />
          ))}

          <path d={area(runsLine)} fill="var(--color-fg-3)" fillOpacity="0.08" />
          <path
            d={runsLine}
            fill="none"
            stroke="var(--color-fg-3)"
            strokeWidth="1.5"
            vectorEffect="non-scaling-stroke"
          />
          <path d={area(incLine)} fill="var(--color-danger)" fillOpacity="0.1" />
          <path
            d={incLine}
            fill="none"
            stroke="var(--color-danger)"
            strokeWidth="1.5"
            vectorEffect="non-scaling-stroke"
          />
        </svg>

        {/* Hover targets sit above the chart so every bucket stays inspectable
            without turning the SVG into an event surface. */}
        <div className="absolute inset-0 flex">
          {buckets.map((b, i) => (
            <div
              key={i}
              className="flex-1 transition-colors hover:bg-white/[0.03]"
              title={`${new Date(b.t).toLocaleTimeString([], {
                hour: '2-digit',
                minute: '2-digit',
              })} — ${b.runs} run${b.runs === 1 ? '' : 's'}, ${b.incidents} incident${
                b.incidents === 1 ? '' : 's'
              }, ${b.calls} tool calls`}
            />
          ))}
        </div>
      </div>

      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px] text-fg-3">
        <span className="flex items-center gap-1.5">
          <span className="h-px w-3 bg-fg-3" aria-hidden /> supervised runs
        </span>
        <span className="flex items-center gap-1.5">
          <span className="h-px w-3 bg-danger" aria-hidden /> ended as incidents
        </span>
        <span className="tnum ml-auto">
          peak {max} at{' '}
          {new Date(peak.t).toLocaleTimeString([], {
            hour: '2-digit',
            minute: '2-digit',
          })}
        </span>
      </div>
    </div>
  );
}
