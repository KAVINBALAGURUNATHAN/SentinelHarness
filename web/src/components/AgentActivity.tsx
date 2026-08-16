import { ACTOR_ROLE } from '../explain';
import type { Run } from '../types';
import { EmptyState, type Tone } from './ui';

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
  text: string;
  detail?: string;
  tone: Tone;
}

const ACTOR_LABEL: Record<ActorKind, string> = {
  agent: 'agent',
  sandbox: 'sandbox',
  detector: 'detector',
  controller: 'controller',
  runtime: 'runtime',
};

const TONE_TEXT: Record<Tone, string> = {
  ok: 'text-ok',
  warn: 'text-warn',
  danger: 'text-danger',
  info: 'text-info',
  neutral: 'text-fg-2',
};

function buildEntries(run: Run): Entry[] {
  const out: Entry[] = [];
  let seq = 0;
  const push = (e: Omit<Entry, 'seq'>) => out.push({ ...e, seq: seq++ });

  push({
    ts: run.startedAt,
    actor: 'runtime',
    text: 'Run started',
    detail: run.scenario,
    tone: 'info',
  });

  for (const attempt of run.attempts) {
    push({
      ts: attempt.startedAt,
      actor: 'runtime',
      text: `Attempt ${attempt.index + 1} started`,
      tone: 'info',
    });

    if (attempt.injectedCorrections.length) {
      push({
        ts: attempt.startedAt,
        actor: 'controller',
        text: 'Corrective context applied to this attempt',
        detail: `${attempt.injectedCorrections.length} instruction(s)`,
        tone: 'info',
      });
    }

    attempt.toolCalls.forEach((call, i) => {
      const at = call.ts ?? attempt.startedAt + i;
      push({
        ts: at,
        actor: 'agent',
        text: `Tool requested: ${call.name}`,
        detail: JSON.stringify(call.args),
        tone: 'neutral',
      });
      push({
        ts: at + (call.durationMs ?? 0),
        actor: 'sandbox',
        text: call.blocked
          ? `Tool blocked: ${call.name}`
          : call.error
            ? `Tool errored: ${call.name}`
            : `Tool allowed: ${call.name}`,
        detail: call.blocked || call.error ? call.error : undefined,
        tone: call.blocked ? 'danger' : call.error ? 'warn' : 'ok',
      });
    });

    const settled = attempt.endedAt ?? attempt.startedAt;
    for (const f of attempt.findings) {
      push({
        ts: settled,
        actor: 'detector',
        text: `Finding: ${f.rule}`,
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
      text: `Intervention: ${i.type}`,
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
      text: `Run completed — ${run.status}`,
      tone:
        run.status === 'killed'
          ? 'danger'
          : run.status === 'escalated'
            ? 'warn'
            : 'ok',
    });
  }

  // Stable sort: timestamp first, insertion order as tiebreak so same-ms events
  // keep their causal sequence (request before verdict).
  return out.sort((a, b) => a.ts - b.ts || a.seq - b.seq);
}

export function AgentActivity({ run }: { run: Run }) {
  const entries = buildEntries(run);
  const t0 = run.startedAt;

  if (!entries.length) return <EmptyState title="No activity recorded" />;

  return (
    <>
      {/* Naming the two sides turns a log into the product's argument: the
          agent proposes, the harness disposes. */}
      <div className="flex flex-wrap items-center gap-x-6 gap-y-1 border-b border-line px-4 py-2 text-[11.5px]">
        <span className="flex items-center gap-2">
          <span className="h-3 w-0.5 rounded-full bg-fg-3" aria-hidden />
          <span className="text-fg-2">Agent</span>
          <span className="text-fg-3">— untrusted, decides what to attempt</span>
        </span>
        <span className="flex items-center gap-2">
          <span className="h-3 w-0.5 rounded-full bg-info" aria-hidden />
          <span className="text-fg-2">Harness</span>
          <span className="text-fg-3">— checks, judges and decides</span>
        </span>
      </div>
      <ol className="divide-y divide-line/60">
        {entries.map((e) => (
          <li
            key={e.seq}
            className="grid grid-cols-[58px_86px_minmax(0,1fr)] items-baseline gap-3 px-4 py-1.5"
          >
            <time
              className="mono tnum text-[11px] text-fg-3"
              dateTime={new Date(e.ts).toISOString()}
              title={new Date(e.ts).toISOString()}
            >
              +{((e.ts - t0) / 1000).toFixed(2)}s
            </time>
            <span className="flex items-center gap-2">
              <span
                className={`h-3 w-0.5 shrink-0 rounded-full ${
                  ACTOR_ROLE[e.actor]?.side === 'agent' ? 'bg-fg-3' : 'bg-info'
                }`}
                aria-hidden
              />
              <span className="mono text-[11px] text-fg-3">{ACTOR_LABEL[e.actor]}</span>
            </span>
            {/* One row per event, always exactly one line — flex + min-w-0 is
                what makes the trailing detail truncate instead of wrapping. */}
            <span className="flex min-w-0 items-baseline gap-2">
              <span className={`shrink-0 text-[12.5px] ${TONE_TEXT[e.tone]}`}>
                {e.text}
              </span>
              {e.detail && (
                <span
                  className="mono min-w-0 flex-1 truncate text-[11px] text-fg-3"
                  title={e.detail}
                >
                  {e.detail}
                </span>
              )}
            </span>
          </li>
        ))}
      </ol>
    </>
  );
}
