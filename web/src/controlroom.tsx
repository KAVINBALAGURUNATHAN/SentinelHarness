import { Dot, type Tone } from './components/ui';
import { CountUp } from './components/reactbits/CountUp';
import type { Harness } from './useHarness';

/**
 * Store-wide summary strip for the Overview.
 *
 * Every value is a lifetime total from /api/stats, not a count of the loaded
 * page of runs. When the stats endpoint is unavailable the hook falls back to
 * the page, and the strip says so rather than presenting it as a total.
 *
 * The execution-path stepper, live event stream and health panel that used to
 * sit beside this now live where they explain something: the lifecycle and
 * activity trace on each run's detail page.
 */
export function Telemetry({ h }: { h: Harness }) {
  const dayAgo = Date.now() - 86_400_000;

  // A "last 24h" delta is only honest when the loaded page of runs reaches back
  // past the 24h boundary, or already holds every run in the store. Otherwise
  // the page could be cutting the window short, and the delta is not shown.
  const oldest = h.runs.reduce(
    (min, r) => Math.min(min, r.startedAt),
    Number.POSITIVE_INFINITY,
  );
  const windowComplete = h.runs.length >= h.stats.runs || oldest < dayAgo;
  const recent = h.runs.filter((r) => r.startedAt >= dayAgo);

  const items: { label: string; value: number; delta: number; tone?: Tone }[] = [
    { label: 'Runs supervised', value: h.stats.runs, delta: recent.length },
    {
      label: 'Fixed and retried',
      value: h.stats.healed,
      delta: recent.filter((r) => r.status === 'healed').length,
      tone: 'ok',
    },
    {
      label: 'Blocked and stopped',
      value: h.stats.stopped,
      delta: recent.filter((r) => r.status === 'killed' || r.status === 'escalated')
        .length,
      tone: 'danger',
    },
    {
      label: 'Awaiting review',
      value: h.stats.review,
      delta: recent.filter((r) => r.status === 'review').length,
      tone: 'warn',
    },
  ];

  return (
    <div>
      <div className="grid grid-cols-2 gap-px overflow-hidden rounded-md border border-line bg-line lg:grid-cols-4">
        {items.map((m) => (
          <div key={m.label} className="bg-panel px-4 py-3">
            <div className="flex items-center gap-2">
              {m.tone && <Dot tone={m.tone} />}
              <span className="text-[13px] text-fg-3">{m.label}</span>
            </div>
            <div className="mt-1 flex items-baseline gap-2">
              <CountUp
                to={m.value}
                className="tnum block text-[20px] font-medium leading-tight tracking-tight text-fg"
              />
              {windowComplete && (m.delta > 0 || m.label === 'Runs supervised') && (
                <span className="tnum text-[12px] text-fg-3">
                  {m.delta > 0 ? `+${m.delta}` : 'None'} in last 24h
                </span>
              )}
            </div>
          </div>
        ))}
      </div>
      {!h.stats.lifetime && (
        <p className="mt-1.5 text-[12px] text-fg-3">
          Store totals unavailable — counts cover the {h.runs.length} most recent runs only.
        </p>
      )}
    </div>
  );
}
