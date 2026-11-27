import { ACTOR_ROLE } from '../explain';
import type { Run } from '../types';
import { Dot, EmptyState, type Tone } from './ui';

/**
 * Dense chronological trace of what the agent did and what the harness did back.
 *
 * Every row is reconstructed from a timestamp the backend actually recorded —
 * run.startedAt, attempt.startedAt/endedAt, toolCall.ts, intervention.ts. No
 * row is synthesised or interpolated, so the trace can be trusted as evidence.
 * Tool calls recorded before `ts` was added simply fall back to attempt order.
 */

type ActorKind = 'agent' | 'sandbox' | 'detector' | 'controller' | 'runtime';

interface Entry {
  ts: number;
  seq: number;
  actor: ActorKind;
  /** Plain-language event, always neutral text. */
  text: string;
  /** Recorded identifier the event is about (tool, rule, decision), shown in mono. */
  ident?: string;
  detail?: string;
  /** State carried by the row marker only; neutral rows get no colour. */
  tone: Tone;
}

function buildEntries(run: Run): Entry[] {
  const out: Entry[] = [];
  let seq = 0;
  const push = (e: Omit<Entry, 'seq'>) => out.push({ ...e, seq: seq++ });

  push({
    ts: run.startedAt,
    actor: 'runtime',
    text: 'Run started',
    ident: run.scenario,
    tone: 'neutral',
  });

  for (const attempt of run.attempts) {
    push({
      ts: attempt.startedAt,
      actor: 'runtime',
      text: `Attempt ${attempt.index + 1} started`,
      tone: 'neutral',
    });

    if (attempt.injectedCorrections.length) {
      push({
        ts: attempt.startedAt,
        actor: 'controller',
        text: 'Corrective context applied to this attempt',
        detail: `${attempt.injectedCorrections.length} instruction(s)`,
        tone: 'neutral',
      });
    }

    attempt.toolCalls.forEach((call, i) => {
      const at = call.ts ?? attempt.startedAt + i;
      push({
        ts: at,
        actor: 'agent',
        text: 'Tool requested',
        ident: call.name,
        detail: JSON.stringify(call.args),
        tone: 'neutral',
      });
      push({
        ts: at + (call.durationMs ?? 0),
        actor: 'sandbox',
        text: call.blocked ? 'Tool blocked' : call.error ? 'Tool errored' : 'Tool allowed',
        ident: call.name,
        detail: call.blocked || call.error ? call.error : undefined,
        tone: call.blocked ? 'danger' : call.error ? 'warn' : 'neutral',
      });
    });

    const settled = attempt.endedAt ?? attempt.startedAt;
    for (const f of attempt.findings) {
      push({
        ts: settled,
        actor: 'detector',
        text: 'Finding',
        ident: f.rule,
        detail: f.message,
        tone: f.severity === 'kill' ? 'danger' : 'warn',
      });
    }
    if (attempt.status !== 'running' && !attempt.findings.length) {
      push({
        ts: settled,
        actor: 'detector',
        text: 'No violations detected',
        tone: 'ok',
      });
    }
  }

  for (const i of run.interventions) {
    push({
      ts: i.ts,
      actor: 'controller',
      text: 'Intervention',
      ident: i.type,
      detail: i.reason,
      tone:
        i.type === 'kill' || i.type === 'escalate'
          ? 'danger'
          : i.type === 'observe'
            ? 'ok'
            : 'warn',
    });
  }

  if (run.endedAt) {
    push({
      ts: run.endedAt,
      actor: 'runtime',
      text: 'Run completed',
      ident: run.status,
      tone:
        run.status === 'killed'
          ? 'danger'
          : run.status === 'escalated' || run.status === 'review'
            ? 'warn'
            : 'ok',
    });
  }

  // Stable sort: timestamp first, insertion order as tiebreak so same-ms events
  // keep their causal sequence (request before verdict).
  return out.sort((a, b) => a.ts - b.ts || a.seq - b.seq);
}

/**
 * Side marker. The agent gets a hollow ring, the harness a filled square — a
 * shape difference rather than a colour, so the trust boundary stays legible
 * without spending a state colour on it.
 */
function SideMark({ side }: { side: 'agent' | 'harness' }) {
  return side === 'agent' ? (
    <span className="h-2 w-2 shrink-0 rounded-full border border-fg-3" aria-hidden />
  ) : (
    <span className="h-2 w-2 shrink-0 rounded-[2px] bg-fg-3/70" aria-hidden />
  );
}

export function AgentActivity({ run }: { run: Run }) {
  const entries = buildEntries(run);
  const t0 = run.startedAt;

  if (!entries.length) return <EmptyState title="No activity recorded" />;

  return (
    <>
      {/* Naming the two sides turns a log into the product's argument: the
          agent proposes, the harness disposes. */}
      <div className="flex flex-wrap items-center gap-x-6 gap-y-1 border-b border-line px-3.5 py-2 text-[12.5px]">
        <span className="flex items-center gap-2">
          <SideMark side="agent" />
          <span className="text-fg-2">Agent</span>
          <span className="text-fg-3">untrusted · decides what to attempt</span>
        </span>
        <span className="flex items-center gap-2">
          <SideMark side="harness" />
          <span className="text-fg-2">Harness</span>
          <span className="text-fg-3">sandbox, detector, controller, runtime · checks and decides</span>
        </span>
      </div>
      <ol className="divide-y divide-line/60">
        {entries.map((e) => {
          const side = ACTOR_ROLE[e.actor]?.side ?? 'harness';
          return (
            <li
              key={e.seq}
              className="grid grid-cols-[64px_150px_6px_minmax(0,1fr)] items-baseline gap-3 px-3.5 py-1.5"
            >
              <time
                className="tnum text-right text-[12.5px] text-fg-3"
                dateTime={new Date(e.ts).toISOString()}
                title={new Date(e.ts).toISOString()}
              >
                +{((e.ts - t0) / 1000).toFixed(2)}s
              </time>
              <span className="flex items-center gap-2">
                <SideMark side={side} />
                <span className="text-[13px] text-fg-2">
                  {ACTOR_ROLE[e.actor]?.label ?? e.actor}
                </span>
                {side === 'agent' && (
                  <span className="text-[12px] text-fg-3">untrusted</span>
                )}
              </span>
              <span className="relative top-[-1px] inline-flex w-1.5">
                {e.tone !== 'neutral' && <Dot tone={e.tone} />}
              </span>
              {/* The event headline stays on its own; the detail wraps underneath
                  rather than truncating, so a reason is never hidden behind "…".
                  Mono only when the detail is JSON (an identifier payload);
                  prose explanations read in the sans face. */}
              <span className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
                <span className="inline-flex shrink-0 items-baseline gap-2 text-[13.5px] text-fg">
                  {e.text}
                  {e.ident && <span className="mono text-fg-2">{e.ident}</span>}
                </span>
                {e.detail && (
                  <span
                    className={`min-w-0 max-w-full break-words text-fg-3 ${
                      /^[[{]/.test(e.detail.trim()) ? 'mono text-[12px]' : 'text-[13px]'
                    }`}
                  >
                    {e.detail}
                  </span>
                )}
              </span>
            </li>
          );
        })}
      </ol>
    </>
  );
}
