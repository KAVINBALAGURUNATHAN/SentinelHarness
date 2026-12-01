import { useEffect, useMemo, useRef, useState } from 'react';
import { buildStory, flattenStory, replayDelay, type StoryActor, type StoryRow } from '../story';
import type { Run } from '../types';
import { Dot, ms } from './ui';

/**
 * The run as a vertical story: who acted, what they did, and the identifier
 * the runtime recorded for it, grouped by attempt.
 *
 * Replay re-reveals the recorded rows in order at a readable pace. It never
 * adds a row; it only hides the ones after the playhead. While a run is live
 * the rows arrive over SSE instead, and replay waits until it settles.
 */

const ACTOR: Record<StoryActor, { label: string; side: 'agent' | 'harness' | 'human' }> = {
  agent: { label: 'Agent', side: 'agent' },
  sandbox: { label: 'Sandbox', side: 'harness' },
  detector: { label: 'Detector', side: 'harness' },
  controller: { label: 'Controller', side: 'harness' },
  runtime: { label: 'Runtime', side: 'harness' },
  human: { label: 'Human', side: 'human' },
};

/**
 * Side marker on the rail. Shape, not colour, carries the trust boundary:
 * the agent is a hollow ring, Sentinel a filled square, a person a filled
 * circle. State colour stays free to mean state.
 */
function Marker({ side }: { side: 'agent' | 'harness' | 'human' }) {
  if (side === 'agent')
    return <span className="block h-2 w-2 rounded-full border border-fg-2 bg-panel" aria-hidden />;
  if (side === 'human') return <span className="block h-2 w-2 rounded-full bg-fg-2" aria-hidden />;
  return <span className="block h-2 w-2 rounded-[2px] bg-fg-3" aria-hidden />;
}

function offset(ts: number, t0: number) {
  const s = Math.max(0, ts - t0) / 1000;
  if (s < 60) return `+${s.toFixed(2)}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `+${m}m ${Math.round(s % 60)}s`;
  return `+${Math.floor(m / 60)}h ${m % 60}m`;
}

function usePrefersReducedMotion() {
  const q = '(prefers-reduced-motion: reduce)';
  const [reduced, setReduced] = useState(() => window.matchMedia?.(q).matches ?? false);
  useEffect(() => {
    const m = window.matchMedia?.(q);
    if (!m) return;
    const on = () => setReduced(m.matches);
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, []);
  return reduced;
}

function Row({
  row,
  t0,
  index,
  current,
  enter,
  last,
}: {
  row: StoryRow;
  t0: number;
  index: number;
  current: boolean;
  enter: boolean;
  last: boolean;
}) {
  // Captured once at mount: a row animates in only if it arrived after the
  // timeline was already on screen (live SSE, or a replay step).
  const [animate] = useState(enter);
  const ref = useRef<HTMLLIElement>(null);
  const actor = ACTOR[row.actor];
  const isJson = !!row.detail && /^[[{]/.test(row.detail.trim());

  useEffect(() => {
    if (current) ref.current?.scrollIntoView({ block: 'nearest' });
  }, [current]);

  return (
    <li
      ref={ref}
      data-testid="story-row"
      data-index={index}
      data-current={current || undefined}
      className={`relative grid grid-cols-[52px_16px_minmax(0,1fr)] gap-x-2 py-1.5 pr-3 @2xl:grid-cols-[60px_16px_132px_minmax(0,1fr)] ${
        animate ? 'story-enter' : ''
      } ${current ? 'bg-white/[0.035]' : ''}`}
    >
      <time
        className="tnum pt-px text-right text-[12px] leading-5 text-fg-3"
        dateTime={new Date(row.ts).toISOString()}
        title={new Date(row.ts).toLocaleString()}
      >
        {offset(row.ts, t0)}
      </time>
      {/* The rail: a hairline joining every marker, top to bottom. */}
      <span className="relative flex justify-center pt-1.5" aria-hidden>
        <span className={`absolute left-1/2 top-0 w-px -translate-x-1/2 bg-line ${last ? 'h-2' : 'h-[calc(100%+12px)]'}`} />
        <span className="relative">
          <Marker side={actor.side} />
        </span>
      </span>
      <span className="col-start-3 flex items-baseline gap-1.5 text-[12.5px] leading-5 text-fg-3 @2xl:col-start-auto">
        {actor.side === 'harness' && row.actor !== 'runtime' && <span>Sentinel</span>}
        <span className="text-fg-2">{actor.side === 'harness' && row.actor !== 'runtime' ? actor.label.toLowerCase() : actor.label}</span>
        {actor.side === 'agent' && <span>untrusted</span>}
        {row.actorName && <span className="mono">{row.actorName}</span>}
      </span>
      <div className="col-start-3 min-w-0 @2xl:col-start-auto">
        <p className="text-[13.5px] leading-5 text-fg">
          {row.tone !== 'neutral' && (
            <span className="relative -top-px mr-2 inline-flex align-middle">
              <Dot tone={row.tone} />
            </span>
          )}
          {row.text}
          {row.subject && <span className="mono ml-2 text-fg">{row.subject}</span>}
        </p>
        {row.idents.map((i) => (
          <p key={i.value} className="mt-0.5 text-[12.5px] leading-[18px] text-fg-3">
            <span className="mono text-fg-2">{i.value}</span>
            {i.gloss && <span> — {i.gloss}</span>}
          </p>
        ))}
        {row.detail && (
          <p
            className={`mt-0.5 line-clamp-3 whitespace-pre-line break-words text-fg-3 ${
              isJson ? 'mono text-[11.5px] leading-4' : 'text-[12.5px] leading-[18px]'
            }`}
            title={row.detail}
          >
            {row.detail}
          </p>
        )}
      </div>
    </li>
  );
}

const BTN =
  'inline-flex h-7 items-center justify-center gap-1.5 rounded-md border border-line bg-raised px-2 text-[12.5px] text-fg-2 transition-colors hover:border-line-strong hover:text-fg disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:border-line disabled:hover:text-fg-2';

function Icon({ d }: { d: string }) {
  return (
    <svg viewBox="0 0 16 16" className="h-3.5 w-3.5 shrink-0" fill="currentColor" aria-hidden>
      <path d={d} />
    </svg>
  );
}

export function StoryTimeline({ run }: { run: Run }) {
  const groups = useMemo(() => buildStory(run), [run]);
  const rows = useMemo(() => flattenStory(groups), [groups]);
  const total = rows.length;
  const live = run.status === 'running' && !run.endedAt;
  const reduced = usePrefersReducedMotion();

  /** Rows shown: null means all of them (not replaying). */
  const [shown, setShown] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<1 | 2>(1);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
  }, []);

  const visible = shown ?? total;
  const atEnd = visible >= total;

  useEffect(() => {
    if (!playing) return;
    if (visible >= total) {
      setPlaying(false);
      return;
    }
    const t = window.setTimeout(
      () => setShown((n) => Math.min(total, (n ?? total) + 1)),
      replayDelay(rows, visible - 1, speed),
    );
    return () => window.clearTimeout(t);
  }, [playing, visible, total, rows, speed]);

  // A live run is shown as it arrives; replay is for a settled record.
  useEffect(() => {
    if (live) {
      setPlaying(false);
      setShown(null);
    }
  }, [live]);

  const go = (n: number) => {
    setPlaying(false);
    const v = Math.max(1, Math.min(total, n));
    setShown(v >= total ? null : v);
  };
  const play = () => {
    if (atEnd) setShown(1);
    setPlaying(true);
  };

  const t0 = run.startedAt;
  let index = -1;
  const replaying = shown !== null || playing;

  return (
    <section className="surface @container" data-testid="story-timeline" aria-label="Run story">
      <header className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-line px-3 py-2">
        <h2 className="text-[14px] font-medium text-fg">What happened</h2>
        {live ? (
          <span className="flex items-center gap-2 text-[12.5px] text-fg-3">
            <Dot tone="info" live />
            Live — steps appear as the runtime records them
          </span>
        ) : (
          <div className="ml-auto flex flex-wrap items-center gap-1.5" role="group" aria-label="Replay">
            <button className={BTN} onClick={() => go(1)} disabled={!total} data-testid="replay-restart" title="Restart" aria-label="Restart">
              <Icon d="M3 3h1.5v10H3zM13 3.5v9L5.5 8z" />
            </button>
            <button className={BTN} onClick={() => go(visible - 1)} disabled={visible <= 1} data-testid="replay-back" title="Step back" aria-label="Step back">
              <Icon d="M11.5 3.5v9L4 8z" />
            </button>
            <button
              className={`${BTN} w-[80px]`}
              onClick={() => (playing ? setPlaying(false) : play())}
              disabled={!total}
              data-testid="replay-toggle"
            >
              {playing ? <Icon d="M4 3h3v10H4zM9 3h3v10H9z" /> : <Icon d="M5 3v10l8-5z" />}
              {playing ? 'Pause' : 'Replay'}
            </button>
            <button className={BTN} onClick={() => go(visible + 1)} disabled={atEnd} data-testid="replay-forward" title="Step forward" aria-label="Step forward">
              <Icon d="M4.5 3.5v9L12 8z" />
            </button>
            <input
              type="range"
              min={1}
              max={Math.max(1, total)}
              value={visible}
              onChange={(e) => go(Number(e.target.value))}
              aria-label="Replay position"
              data-testid="replay-scrubber"
              className="scrubber mx-1 w-28 @lg:w-40"
            />
            <span className="tnum w-[52px] text-[12px] text-fg-3" data-testid="replay-position">
              {visible} / {total}
            </span>
            <button
              className={`${BTN} w-9`}
              onClick={() => setSpeed((s) => (s === 1 ? 2 : 1))}
              aria-label={`Replay speed ${speed}x`}
              data-testid="replay-speed"
            >
              <span className="tnum">{speed}x</span>
            </button>
          </div>
        )}
      </header>

      <div className="flex flex-wrap gap-x-5 gap-y-1 border-b border-line px-3 py-1.5 text-[12px] text-fg-3">
        <span className="flex items-center gap-1.5">
          <Marker side="agent" /> Agent — untrusted, proposes
        </span>
        <span className="flex items-center gap-1.5">
          <Marker side="harness" /> Sentinel and runtime — check and decide
        </span>
        <span className="flex items-center gap-1.5">
          <Marker side="human" /> Human — settles what Sentinel will not
        </span>
      </div>

      <div className="py-1">
        {groups.map((g) => {
          const groupRows = g.rows.filter(() => {
            index++;
            return index < visible;
          });
          const first = index - g.rows.length + 1;
          if (!groupRows.length && !(g.attempt && !g.rows.length && !replaying)) return null;
          return (
            <div key={g.key} data-testid={g.attempt ? `story-attempt-${g.attempt.index + 1}` : undefined}>
              {g.label && (
                <div className="mt-1 flex flex-wrap items-baseline gap-x-3 border-t border-line/70 px-3 pb-1 pt-2">
                  <h3 className="text-[13px] font-medium text-fg">{g.label}</h3>
                  {g.outcome && (
                    <span
                      className="flex items-center gap-1.5 text-[12.5px] text-fg-2"
                      data-testid={g.attempt ? `attempt-outcome-${g.attempt.index + 1}` : undefined}
                    >
                      <Dot tone={g.outcome.tone} live={g.outcome.tone === 'info'} />
                      {g.outcome.label}
                    </span>
                  )}
                  {g.attempt && g.attempt.status !== 'running' && (
                    <span className="tnum text-[12px] text-fg-3">
                      {ms(g.attempt.metrics.durationMs)} · {g.attempt.toolCalls.length} tool call
                      {g.attempt.toolCalls.length === 1 ? '' : 's'}
                    </span>
                  )}
                </div>
              )}
              <ol>
                {groupRows.map((r, k) => {
                  const i = first + k;
                  return (
                    <Row
                      key={r.id}
                      row={r}
                      t0={t0}
                      index={i}
                      current={replaying && i === visible - 1}
                      enter={mounted.current && !reduced}
                      last={i === visible - 1}
                    />
                  );
                })}
              </ol>
            </div>
          );
        })}
        {live && (
          <p className="flex items-center gap-2 px-3 py-2 pl-[78px] text-[12.5px] text-fg-3">
            Waiting for the next step…
          </p>
        )}
      </div>
    </section>
  );
}
