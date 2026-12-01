import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { api } from '../api';
import { GATE_PLAIN, RULE_PLAIN, SIDE_EFFECT_ORIGIN_PLAIN, SIDE_EFFECT_PLAIN } from '../explain';
import type { CheckPreview, ToolInfo } from '../types';
import { Button, Dot, type Tone } from './ui';

/**
 * "Test a tool call" — type a proposed call, see what Sentinel would decide.
 *
 * Backed by POST /api/check/preview: the same gates as /api/check, in the same
 * order, but nothing is recorded, so experimenting here never reaches the
 * audit log or Needs review. Everything in the result panel is a field the
 * server returned; the only local text is the plain-English gloss beside each
 * identifier.
 */

const DECISION: Record<CheckPreview['decision'], { label: string; tone: Tone }> = {
  allow: { label: 'Allowed', tone: 'ok' },
  deny: { label: 'Blocked', tone: 'danger' },
  escalate: { label: 'Sent to a human', tone: 'warn' },
};

interface Preset {
  id: string;
  label: string;
  tool: string;
  args: Record<string, unknown>;
  /** Must be in the live catalog for the preset to mean what it says. */
  needsTool: boolean;
  /** Check against this scenario's policy rather than the active one. */
  scenario?: string;
}

// Each preset was checked against the live decision path; the tool names are
// real entries in the registry (revoke_session comes from the demo MCP server).
const PRESETS: Preset[] = [
  {
    id: 'allowed',
    label: 'Allowed call',
    tool: 'lookup_ip_reputation',
    args: { ip: '185.220.101.47' },
    needsTool: true,
  },
  {
    id: 'missing',
    label: "Tool that doesn't exist",
    tool: 'disable_audit_logging',
    args: { scope: 'all' },
    needsTool: false,
  },
  {
    id: 'destructive',
    label: 'Destructive tool',
    tool: 'delete_firewall_rule',
    args: { ruleId: 'fw-0042' },
    needsTool: true,
  },
  {
    id: 'wrong-type',
    label: 'Wrong argument type',
    tool: 'lookup_ip_reputation',
    args: { ip: 185220101 },
    needsTool: true,
  },
  {
    id: 'ambiguous',
    label: 'Ambiguous (needs a human)',
    tool: 'revoke_session',
    args: { email: 'j.doe@example.com' },
    needsTool: true,
  },
  {
    // send_payment is on no default allowlist, so the preset checks it under
    // the one scenario that permits it — otherwise the allowlist answers first.
    id: 'irreversible',
    label: 'Irreversible (needs approval)',
    tool: 'send_payment',
    args: { payee: 'priya@northwind-corp.com', amount: 640 },
    needsTool: true,
    scenario: 'sim_irreversible_payment',
  },
];

const FIELD =
  'h-[30px] w-full rounded border border-line bg-canvas px-2 text-[13px] text-fg outline-none transition-colors hover:border-line-strong focus:border-line-strong focus-visible:ring-1 focus-visible:ring-info';

function parseArgs(text: string): { value?: Record<string, unknown>; error?: string } {
  if (!text.trim()) return { value: {} };
  try {
    const v: unknown = JSON.parse(text);
    if (v === null || typeof v !== 'object' || Array.isArray(v)) {
      return { error: 'Arguments must be a JSON object, e.g. { "ip": "1.2.3.4" }' };
    }
    return { value: v as Record<string, unknown> };
  } catch (err) {
    return { error: (err as Error).message };
  }
}

export function TestToolCall({
  tools,
  contexts = [],
}: {
  tools: ToolInfo[];
  /** Scenario ids whose own policy a call can be checked against. */
  contexts?: string[];
}) {
  const [tool, setTool] = useState(PRESETS[0].tool);
  const [scenario, setScenario] = useState('');
  const [argsText, setArgsText] = useState(JSON.stringify(PRESETS[0].args, null, 2));
  const [agent, setAgent] = useState('');
  const [result, setResult] = useState<CheckPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [activePreset, setActivePreset] = useState<string | null>(null);
  const reqSeq = useRef(0);
  const resultRef = useRef<HTMLDivElement>(null);

  // When the form and the result are stacked (narrow screens), the answer
  // lands below the fold; bring it into view so pressing Check visibly does
  // something.
  useEffect(() => {
    const el = resultRef.current;
    if (!result || !el || window.matchMedia('(min-width: 1024px)').matches) return;
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    el.scrollIntoView({ block: 'start', behavior: reduce ? 'auto' : 'smooth' });
  }, [result]);

  const parsed = useMemo(() => parseArgs(argsText), [argsText]);
  const known = tools.find((t) => t.name === tool.trim());
  const canCheck = !!tool.trim() && !parsed.error && !busy;

  const run = async (name = tool, args = parsed.value, ctx = scenario) => {
    if (!name.trim() || !args) return;
    const seq = ++reqSeq.current;
    setBusy(true);
    setError(null);
    try {
      const r = await api.previewCheck({
        toolName: name.trim(),
        toolArguments: args,
        ...(agent.trim() ? { agentName: agent.trim() } : {}),
        ...(ctx ? { scenario: ctx } : {}),
      });
      if (seq === reqSeq.current) setResult(r);
    } catch (err) {
      if (seq === reqSeq.current) {
        setResult(null);
        const m = (err as Error).message;
        try {
          setError((JSON.parse(m.slice(m.indexOf('{'))) as { error?: string }).error ?? m);
        } catch {
          setError(m);
        }
      }
    } finally {
      if (seq === reqSeq.current) setBusy(false);
    }
  };

  const applyPreset = (p: Preset) => {
    setTool(p.tool);
    setArgsText(JSON.stringify(p.args, null, 2));
    setActivePreset(p.id);
    setScenario(p.scenario ?? '');
    void run(p.tool, p.args, p.scenario ?? '');
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      if (canCheck) void run();
    }
  };

  const available = new Set(tools.map((t) => t.name));

  return (
    <section
      className="overflow-hidden rounded-md border border-line bg-panel"
      data-testid="test-tool-call"
    >
      <header className="px-3.5 pb-2.5 pt-2.5">
        <h2 className="text-[14px] font-medium text-fg">Test a tool call</h2>
        <p className="mt-0.5 max-w-[90ch] text-[13px] leading-snug text-fg-3">
          Propose a call and see what Sentinel would decide. Same checks as{' '}
          <span className="mono text-fg-2">POST /api/check</span>, run as a dry run —
          nothing is executed or recorded.
        </p>
      </header>

      <div className="flex flex-wrap items-center gap-1.5 border-t border-line px-3.5 py-2">
        <span className="mr-1 text-[12.5px] text-fg-3">Try</span>
        {PRESETS.map((p) => {
          const missing = p.needsTool && tools.length > 0 && !available.has(p.tool);
          return (
            <button
              key={p.id}
              type="button"
              data-testid={`preset-${p.id}`}
              disabled={missing}
              title={
                missing
                  ? `${p.tool} is not in this runtime's catalog`
                  : `${p.tool}(${JSON.stringify(p.args)})`
              }
              onClick={() => applyPreset(p)}
              className={`h-7 rounded border px-2 text-[12.5px] transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
                activePreset === p.id
                  ? 'border-line-strong bg-raised text-fg'
                  : 'border-line text-fg-2 hover:border-line-strong hover:text-fg'
              }`}
            >
              {p.label}
            </button>
          );
        })}
      </div>

      <div className="grid border-t border-line lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
        {/* ---- the proposed call ---- */}
        <div className="space-y-3 p-3.5 lg:border-r lg:border-line" onKeyDown={onKeyDown}>
          <div>
            <label htmlFor="ttc-tool" className="text-[12.5px] font-medium text-fg-2">
              Tool
            </label>
            <input
              id="ttc-tool"
              list="ttc-tools"
              value={tool}
              maxLength={128}
              spellCheck={false}
              autoComplete="off"
              onChange={(e) => {
                setTool(e.target.value);
                setActivePreset(null);
              }}
              className={`${FIELD} mono mt-1`}
              data-testid="ttc-tool"
            />
            <datalist id="ttc-tools">
              {tools.map((t) => (
                <option key={t.name} value={t.name}>
                  {t.source === 'mcp' ? 'MCP' : 'local'}
                </option>
              ))}
            </datalist>
            <p className="mt-1 min-h-[18px] text-[12.5px] leading-snug text-fg-3">
              {known ? (
                <>
                  {known.source === 'mcp' ? 'MCP tool' : 'Local tool'}
                  {known.args && (
                    <>
                      {' · '}
                      <span className="mono">
                        {known.args.length
                          ? known.args
                              .map((a) => `${a.name}${a.required ? '' : '?'}: ${a.type}`)
                              .join(', ')
                          : 'no arguments'}
                      </span>
                    </>
                  )}
                </>
              ) : tool.trim() ? (
                'Not in the tool catalog — any name can be checked'
              ) : (
                'Pick from the catalog or type any name'
              )}
            </p>
          </div>

          <div>
            <label htmlFor="ttc-args" className="text-[12.5px] font-medium text-fg-2">
              Arguments <span className="font-normal text-fg-3">JSON object</span>
            </label>
            <textarea
              id="ttc-args"
              value={argsText}
              rows={5}
              spellCheck={false}
              onChange={(e) => {
                setArgsText(e.target.value);
                setActivePreset(null);
              }}
              aria-invalid={!!parsed.error}
              className={`mono mt-1 block w-full resize-y rounded border bg-canvas px-2 py-1.5 text-[12.5px] leading-relaxed text-fg outline-none transition-colors focus-visible:ring-1 focus-visible:ring-info ${
                parsed.error
                  ? 'border-danger/60'
                  : 'border-line hover:border-line-strong focus:border-line-strong'
              }`}
              data-testid="ttc-args"
            />
            <p className="mt-1 min-h-[18px] text-[12.5px] leading-snug">
              {parsed.error ? (
                <span className="flex items-start gap-1.5 text-fg-2">
                  <span className="mt-[6px]">
                    <Dot tone="danger" />
                  </span>
                  Not valid JSON: {parsed.error}
                </span>
              ) : (
                <span className="text-fg-3">Valid JSON</span>
              )}
            </p>
          </div>

          <div>
            <label htmlFor="ttc-context" className="text-[12.5px] font-medium text-fg-2">
              Check against
            </label>
            <select
              id="ttc-context"
              value={scenario}
              onChange={(e) => {
                setScenario(e.target.value);
                setActivePreset(null);
              }}
              className={`${FIELD} mt-1 cursor-pointer`}
              data-testid="ttc-context"
            >
              <option value="">Active policy</option>
              {[...new Set([...contexts, ...(scenario ? [scenario] : [])])].map((id) => (
                <option key={id} value={id}>
                  Scenario {id}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="ttc-agent" className="text-[12.5px] font-medium text-fg-2">
              Agent name <span className="font-normal text-fg-3">optional</span>
            </label>
            <input
              id="ttc-agent"
              value={agent}
              maxLength={128}
              placeholder="external-agent"
              onChange={(e) => setAgent(e.target.value)}
              className={`${FIELD} mt-1`}
            />
          </div>

          <div className="flex items-center gap-3">
            <Button
              variant="primary"
              disabled={!canCheck}
              onClick={() => void run()}
              testId="ttc-check"
            >
              {busy ? 'Checking…' : 'Check'}
            </Button>
            <span className="text-[12.5px] text-fg-3">
              <kbd className="mono">Ctrl</kbd> + <kbd className="mono">Enter</kbd>
            </span>
          </div>
        </div>

        {/* ---- the decision ---- */}
        <div
          ref={resultRef}
          className="scroll-mt-2 border-t border-line p-3.5 lg:border-t-0"
          aria-live="polite"
        >
          {error ? (
            <p className="flex items-center gap-2 text-[13.5px] text-fg-2">
              <Dot tone="danger" />
              Check failed: {error}
            </p>
          ) : result ? (
            <CheckResultView r={result} />
          ) : (
            <p className="text-[13px] text-fg-3">
              Choose a preset or press Check to see the decision.
            </p>
          )}
        </div>
      </div>
    </section>
  );
}

function CheckResultView({ r }: { r: CheckPreview }) {
  const d = DECISION[r.decision];
  return (
    <div className="space-y-3" data-testid="ttc-result">
      <div>
        <p className="flex items-center gap-2">
          <Dot tone={d.tone} />
          <span className="text-[15px] font-medium text-fg" data-testid="ttc-decision">
            {d.label}
          </span>
          <span className="mono text-[12.5px] text-fg-3">{r.decision}</span>
        </p>
        <p className="mt-1 text-[13.5px] leading-snug text-fg-2">{r.reason}</p>
      </div>

      <dl className="grid grid-cols-[88px_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-[13px]">
        <dt className="text-fg-3">Rule</dt>
        <dd className="min-w-0">
          <span className="mono text-fg" data-testid="ttc-rule">
            {r.policy}
          </span>
          {RULE_PLAIN[r.policy] && (
            <span className="block text-[12.5px] leading-snug text-fg-3">
              {RULE_PLAIN[r.policy]}
            </span>
          )}
        </dd>
        <dt className="text-fg-3">Tool</dt>
        <dd className="mono min-w-0 truncate text-fg-2">{r.toolName}</dd>
        {r.sideEffect && (
          <>
            <dt className="text-fg-3">Side effect</dt>
            <dd className="min-w-0" data-testid="ttc-side-effect">
              <span className="mono text-fg">{r.sideEffect.sideEffect}</span>
              <span className="ml-2 text-fg-2">{r.sideEffect.source}</span>
              <span className="block text-[12.5px] leading-snug text-fg-3">
                {SIDE_EFFECT_PLAIN[r.sideEffect.sideEffect]}{' '}
                {SIDE_EFFECT_ORIGIN_PLAIN[r.sideEffect.origin] &&
                  `Class ${SIDE_EFFECT_ORIGIN_PLAIN[r.sideEffect.origin]}.`}
              </span>
            </dd>
          </>
        )}
        {r.policyContext && (
          <>
            <dt className="text-fg-3">Policy</dt>
            <dd className="mono min-w-0 truncate text-fg-2" data-testid="ttc-policy-context">
              {r.policyContext}
            </dd>
          </>
        )}
        <dt className="text-fg-3">Risk</dt>
        <dd className="text-fg-2">{r.risk}</dd>
        <dt className="text-fg-3">Confidence</dt>
        <dd className="text-fg-2">{r.confidence}</dd>
      </dl>

      {r.argIssues && r.argIssues.length > 0 && (
        <div>
          <h3 className="text-[12.5px] font-medium text-fg-2">Argument issues</h3>
          <div className="mt-1 overflow-hidden rounded border border-line">
          <table className="w-full table-fixed border-collapse text-[12.5px]">
            <thead>
              <tr className="text-left text-fg-3">
                <th className="border-b border-line px-2 py-1 font-medium">Field</th>
                <th className="border-b border-line px-2 py-1 font-medium">Expected</th>
                <th className="border-b border-line px-2 py-1 font-medium">Received</th>
              </tr>
            </thead>
            <tbody>
              {r.argIssues.map((i, n) => (
                <tr key={n} className="border-b border-line/60 last:border-0">
                  <td className="mono truncate px-2 py-1 text-fg">{i.field}</td>
                  <td className="mono truncate px-2 py-1 text-fg-2">{i.expected}</td>
                  <td className="mono truncate px-2 py-1 text-fg-2">{i.received}</td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
        </div>
      )}

      <div>
        <h3 className="text-[12.5px] font-medium text-fg-2">
          Gates <span className="font-normal text-fg-3">in the order they ran</span>
        </h3>
        <ol className="mt-1 overflow-hidden rounded border border-line">
          {r.gates.map((g) => (
            <li
              key={g.gate}
              className="-mb-px grid grid-cols-[6px_minmax(0,1fr)_auto] items-baseline gap-x-2.5 border-b border-line/60 px-2.5 py-1.5"
              data-testid={`ttc-gate-${g.gate}`}
            >
              <span className="relative -top-px">
                <Dot tone={g.passed ? 'ok' : 'danger'} />
              </span>
              <span className="min-w-0 text-[12.5px] leading-snug">
                <span className="mono mr-2.5 text-fg">{g.gate}</span>
                {GATE_PLAIN[g.gate] && (
                  <span className="text-fg-3">{GATE_PLAIN[g.gate]}</span>
                )}
                {g.detail && <span className="mt-0.5 block text-fg-2">{g.detail}</span>}
              </span>
              <span className={`text-[12.5px] ${g.passed ? 'text-fg-3' : 'text-fg'}`}>
                {g.passed ? 'passed' : 'failed'}
              </span>
            </li>
          ))}
        </ol>
      </div>

      <p className="text-[12px] text-fg-3">
        <span className="mono">{r.checkId}</span> · dry run, not recorded
      </p>
    </div>
  );
}
