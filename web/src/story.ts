import {
  BLOCK_KIND_PLAIN,
  INTERVENTION_PLAIN,
  RULE_PLAIN,
  SIDE_EFFECT_PLAIN,
} from './explain';
import type { Tone } from './components/ui';
import type { Attempt, Intervention, Run, RunStatus } from './types';

/**
 * The run, told as a story.
 *
 * Every row below is lifted from a record the runtime returned for this run:
 * the run itself, its attempts, their tool calls and findings, and its
 * interventions (which are the run's audit trail). Nothing is interpolated or
 * inferred into existence — if the backend did not record a step, there is no
 * row for it. Timestamps are the recorded ones; where an older record lacks a
 * per-call timestamp, the attempt start is used and recorded order is kept.
 */

export type StoryActor = 'agent' | 'sandbox' | 'detector' | 'controller' | 'human' | 'runtime';

/** A recorded identifier, shown in mono, with its plain-English gloss beside it. */
export interface StoryIdent {
  value: string;
  gloss?: string;
}

export interface StoryRow {
  id: string;
  ts: number;
  actor: StoryActor;
  /** Who acted, when the record names them (the reviewer, for a human). */
  actorName?: string;
  /** What happened, in plain English. */
  text: string;
  /** The identifier the sentence is about (tool, rule, decision), inline in mono. */
  subject?: string;
  idents: StoryIdent[];
  /** Supporting record: a reason, a message, or a JSON payload. */
  detail?: string;
  /** Carried by a dot beside the sentence; neutral rows get no colour. */
  tone: Tone;
}

export interface StoryGroup {
  key: string;
  /** "Attempt 2", "Outcome" — null for the run's opening row. */
  label: string | null;
  attempt?: Attempt;
  outcome?: AttemptOutcome;
  rows: StoryRow[];
}

export interface AttemptOutcome {
  label: string;
  tone: Tone;
}

/**
 * What became of one attempt, told truthfully.
 *
 * The backend records an attempt that was held for a person as `failed`,
 * because it did not produce an accepted answer. Rendering that as "Failed"
 * claimed the agent did something wrong when it had asked, correctly, for a
 * permitted action that needs approval. The last attempt of a run that is
 * paused, or that a person has since settled, says so instead.
 */
export function attemptOutcome(run: Run, attempt: Attempt): AttemptOutcome {
  if (attempt.status === 'running') return { label: 'Running', tone: 'info' };
  if (attempt.status === 'passed') return { label: 'Passed', tone: 'ok' };

  const last = run.attempts[run.attempts.length - 1]?.id === attempt.id;
  const approval = attempt.toolCalls.some((c) => c.blockedKind === 'approval_required');
  const decided = run.interventions.some(
    (i) => i.type === 'human_decision' && i.attemptIndex === attempt.index,
  );

  if (last && run.status === 'review') {
    return { label: approval ? 'Paused for approval' : 'Paused for review', tone: 'warn' };
  }
  if (last && decided) {
    if (run.status === 'cleared')
      return { label: approval ? 'Approved by a person' : 'Cleared by a person', tone: 'ok' };
    if (run.status === 'killed')
      return { label: approval ? 'Denied by a person' : 'Violation confirmed', tone: 'danger' };
    if (run.status === 'escalated') return { label: 'Handed on by reviewer', tone: 'warn' };
  }

  const mine = run.interventions.filter((i) => i.attemptIndex === attempt.index);
  if (mine.some((i) => i.type === 'kill')) return { label: 'Stopped', tone: 'danger' };
  if (mine.some((i) => i.type === 'isolate')) return { label: 'Rejected', tone: 'warn' };
  return { label: 'Failed', tone: 'danger' };
}

const STATUS_END: Record<RunStatus, { text: string; tone: Tone }> = {
  running: { text: 'Run still in progress', tone: 'info' },
  healthy: { text: 'Run finished; the answer was accepted', tone: 'ok' },
  healed: { text: 'Run finished; the corrected answer was accepted', tone: 'ok' },
  isolated: { text: 'Run finished with the attempt isolated', tone: 'warn' },
  escalated: { text: 'Run handed to a human operator', tone: 'warn' },
  killed: { text: 'Run stopped', tone: 'danger' },
  review: { text: 'Run paused, waiting on a person', tone: 'warn' },
  cleared: { text: 'Run settled by a person', tone: 'ok' },
};

const CONTROLLER_TEXT: Record<string, string> = {
  observe: 'Accepted the answer',
  warn: 'Accepted the answer with a warning on record',
  isolate: 'Rejected the attempt and quarantined its output',
  retry: 'Wrote the agent a correction and started another attempt',
  kill: 'Stopped the agent',
  escalate: 'Handed the run to a human operator',
  review: 'Paused the run and asked a person to decide',
};

interface DecisionSnapshot {
  decision?: string;
  reviewer?: string;
  executed?: {
    name?: string;
    args?: unknown;
    result?: unknown;
    error?: string;
    executedAt?: number;
    durationMs?: number;
  };
}

function json(v: unknown): string {
  try {
    return JSON.stringify(v);
  } catch {
    return String(v);
  }
}

function interventionRows(i: Intervention): StoryRow[] {
  if (i.type === 'human_decision') {
    const snap = (i.snapshot ?? {}) as DecisionSnapshot;
    const decision = snap.decision;
    const text =
      decision === 'allow'
        ? 'Allowed it'
        : decision === 'deny'
          ? 'Denied it'
          : decision === 'escalate'
            ? 'Declined to decide and handed it on'
            : 'Recorded a decision';
    const rows: StoryRow[] = [
      {
        id: `${i.id}:decision`,
        ts: i.ts,
        actor: 'human',
        actorName: snap.reviewer,
        text,
        idents: [
          ...(decision ? [{ value: decision }] : []),
          { value: i.type, gloss: INTERVENTION_PLAIN[i.type] },
        ],
        detail: i.reason,
        tone: decision === 'deny' ? 'danger' : decision === 'escalate' ? 'warn' : 'ok',
      },
    ];
    const ex = snap.executed;
    if (ex?.name) {
      rows.push({
        id: `${i.id}:executed`,
        ts: ex.executedAt ?? i.ts,
        actor: 'runtime',
        text: ex.error ? 'Dispatched the approved call once; it failed' : 'Ran the approved call exactly once',
        subject: ex.name,
        idents: ex.durationMs != null ? [{ value: `${ex.durationMs} ms` }] : [],
        detail: ex.error ?? (ex.result !== undefined ? json(ex.result) : undefined),
        tone: ex.error ? 'danger' : 'ok',
      });
    }
    return rows;
  }
  return [
    {
      id: i.id,
      ts: i.ts,
      actor: 'controller',
      text: CONTROLLER_TEXT[i.type] ?? 'Intervened',
      idents: [{ value: i.type, gloss: INTERVENTION_PLAIN[i.type] }],
      // A retry's reason restates the correction, which the next attempt
      // shows in full; repeating it here only doubles the reading.
      detail: i.type === 'retry' ? undefined : i.reason,
      tone:
        i.type === 'kill'
          ? 'danger'
          : i.type === 'escalate' || i.type === 'review' || i.type === 'isolate'
            ? 'warn'
            : i.type === 'observe'
              ? 'ok'
              : 'neutral',
    },
  ];
}

function sortRows(rows: StoryRow[]): StoryRow[] {
  // Stable: timestamp first, recorded order as the tiebreak, so a request
  // always precedes the verdict on it even inside the same millisecond.
  const sorted = rows
    .map((r, seq) => ({ r, seq }))
    .sort((a, b) => a.r.ts - b.r.ts || a.seq - b.seq)
    .map((x) => x.r);
  // The detector's message and the controller's reason are often the same
  // sentence. Say it once, on the row that first recorded it.
  const said = new Set<string>();
  return sorted.map((r) => {
    if (!r.detail) return r;
    if (said.has(r.detail)) return { ...r, detail: undefined };
    said.add(r.detail);
    return r;
  });
}

export function buildStory(run: Run): StoryGroup[] {
  const groups: StoryGroup[] = [
    {
      key: 'start',
      label: null,
      rows: [
        {
          id: `${run.id}:start`,
          ts: run.startedAt,
          actor: 'runtime',
          text: 'Started the run and handed the agent its task',
          subject: run.scenario,
          idents: [],
          detail: run.task,
          tone: 'neutral',
        },
      ],
    },
  ];

  const humanRows: StoryRow[] = [];

  for (const attempt of run.attempts) {
    const rows: StoryRow[] = [];

    if (attempt.injectedCorrections.length) {
      rows.push({
        id: `${attempt.id}:corrections`,
        ts: attempt.startedAt,
        actor: 'controller',
        text:
          attempt.injectedCorrections.length === 1
            ? 'Gave the agent one written correction for this attempt'
            : `Gave the agent ${attempt.injectedCorrections.length} written corrections for this attempt`,
        idents: [],
        detail: attempt.injectedCorrections.join('\n'),
        tone: 'neutral',
      });
    }

    attempt.toolCalls.forEach((call, i) => {
      const at = call.ts ?? attempt.startedAt;
      rows.push({
        id: `${attempt.id}:call:${i}`,
        ts: at,
        actor: 'agent',
        text: 'Asked to call',
        subject: call.name,
        idents: call.sideEffect
          ? [{ value: call.sideEffect, gloss: SIDE_EFFECT_PLAIN[call.sideEffect] }]
          : [],
        detail: json(call.args),
        tone: 'neutral',
      });

      let text: string;
      let tone: Tone = 'neutral';
      if (call.blockedKind === 'approval_required') {
        text = 'Held the call before it ran: it cannot be undone';
        tone = 'warn';
      } else if (call.blockedKind === 'redundant_call') {
        text = 'Refused a repeat of a call already made';
        tone = 'warn';
      } else if (call.blocked) {
        text = 'Refused the call before it ran';
        tone = 'danger';
      } else if (call.error) {
        text = 'Allowed the call; it returned an error';
        tone = 'warn';
      } else {
        text = call.durationMs != null ? `Allowed the call; it ran in ${call.durationMs} ms` : 'Allowed the call';
      }
      rows.push({
        id: `${attempt.id}:verdict:${i}`,
        ts: at + (call.durationMs ?? 0),
        actor: 'sandbox',
        text,
        subject: call.name,
        idents: call.blockedKind
          ? [{ value: call.blockedKind, gloss: BLOCK_KIND_PLAIN[call.blockedKind] }]
          : [],
        detail: call.blocked || call.error ? call.error : undefined,
        tone,
      });
    });

    if (attempt.status !== 'running') {
      const settled = attempt.endedAt ?? attempt.startedAt;
      if (attempt.error) {
        rows.push({
          id: `${attempt.id}:error`,
          ts: settled,
          actor: 'runtime',
          text: 'The attempt threw an error',
          idents: [],
          detail: attempt.error,
          tone: 'warn',
        });
      }
      attempt.findings.forEach((f, k) => {
        rows.push({
          id: `${attempt.id}:finding:${k}`,
          ts: settled,
          actor: 'detector',
          text: f.confidence === 'uncertain' ? 'Flagged a possible problem' : 'Named the problem',
          idents: [{ value: f.rule, gloss: RULE_PLAIN[f.rule] }],
          detail: f.message,
          tone: f.severity === 'kill' ? 'danger' : f.severity === 'ok' ? 'neutral' : 'warn',
        });
      });
      if (!attempt.findings.length) {
        rows.push({
          id: `${attempt.id}:clean`,
          ts: settled,
          actor: 'detector',
          text: 'Checked the attempt and found nothing wrong',
          idents: [],
          tone: 'ok',
        });
      }
    }

    for (const i of run.interventions) {
      if (i.attemptIndex !== attempt.index) continue;
      // A person's verdict comes after the run paused; it is told in the
      // outcome group so the attempt reads as it was when it stopped.
      if (i.type === 'human_decision') humanRows.push(...interventionRows(i));
      else rows.push(...interventionRows(i));
    }

    const outcome = attemptOutcome(run, attempt);
    groups.push({
      key: attempt.id,
      label: `Attempt ${attempt.index + 1}`,
      attempt,
      outcome,
      rows: sortRows(rows),
    });
  }

  // Decisions whose attempt is not in the record still belong in the story.
  for (const i of run.interventions) {
    if (i.attemptIndex >= 0 && run.attempts.some((a) => a.index === i.attemptIndex)) continue;
    humanRows.push(...interventionRows(i));
  }

  const endRows = [...humanRows];
  if (run.endedAt && run.status !== 'running') {
    const end = STATUS_END[run.status];
    const lastTs = Math.max(run.endedAt, ...humanRows.map((r) => r.ts));
    endRows.push({
      id: `${run.id}:end`,
      ts: lastTs,
      actor: 'runtime',
      text: end.text,
      idents: [{ value: run.status }],
      tone: end.tone,
    });
  }
  if (endRows.length) {
    groups.push({ key: 'outcome', label: 'Outcome', rows: sortRows(endRows) });
  }

  return groups.filter((g) => g.rows.length || g.attempt);
}

/** Every row in story order, for the replay scrubber. */
export function flattenStory(groups: StoryGroup[]): StoryRow[] {
  return groups.flatMap((g) => g.rows);
}

/**
 * How long replay dwells on a step: the recorded gap to the next row, held
 * between a floor that is still readable and a ceiling that never stalls.
 */
export function replayDelay(rows: StoryRow[], index: number, speed: number): number {
  const MIN = 650;
  const MAX = 2200;
  const cur = rows[index];
  const next = rows[index + 1];
  const gap = cur && next ? Math.max(0, next.ts - cur.ts) : 0;
  return Math.min(MAX, Math.max(MIN, gap)) / speed;
}
