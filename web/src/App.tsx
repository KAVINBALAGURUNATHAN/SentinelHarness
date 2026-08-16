import { useEffect, useState } from 'react';
import {
  AuditPage,
  OverviewPage,
  PolicyPage,
  RunsPage,
  ScenariosPage,
} from './pages';
import { Dot } from './components/ui';
import { useHarness } from './useHarness';

/**
 * Application shell: title bar, sidebar navigation, content pane.
 *
 * Routing is hash-based and dependency-free — five destinations don't justify a
 * router. The live-event rail is deliberately the narrowest, quietest column:
 * it is evidence, not the subject.
 */

const ROUTES = [
  { id: 'overview', label: 'Overview' },
  { id: 'runs', label: 'Runs' },
  { id: 'scenarios', label: 'Scenarios' },
  { id: 'audit', label: 'Audit' },
  { id: 'policy', label: 'Policy' },
] as const;

type RouteId = (typeof ROUTES)[number]['id'];

/**
 * Shape-matched skeleton for the first paint: KPI row, then the primary panel.
 * Matches the real layout so nothing jumps when data lands.
 */
function LoadingSkeleton() {
  return (
    <div className="space-y-3" aria-hidden>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="rounded-lg border border-line bg-panel px-4 py-3">
            <div className="h-3 w-20 rounded bg-raised" />
            <div className="mt-2 h-6 w-12 rounded bg-raised" />
            <div className="mt-2 h-3 w-28 rounded bg-raised" />
          </div>
        ))}
      </div>
      <div className="rounded-lg border border-line bg-panel">
        <div className="border-b border-line px-4 py-4">
          <div className="h-4 w-48 rounded bg-raised" />
          <div className="mt-2 h-3 w-80 rounded bg-raised" />
        </div>
        <div className="space-y-3 p-4">
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <div key={i} className="h-9 rounded bg-raised" />
          ))}
        </div>
      </div>
    </div>
  );
}

/** Compact label/value pill for sidebar footer metadata. */
function StatusPill({
  label,
  value,
  tone,
  live,
  mono,
}: {
  label: string;
  value: string;
  tone: 'ok' | 'warn' | 'danger' | 'info' | 'neutral';
  live?: boolean;
  mono?: boolean;
}) {
  return (
    <div className="flex items-center justify-between gap-2 rounded-md border border-line bg-raised px-2.5 py-1.5">
      <span className="text-[11px] text-fg-3">{label}</span>
      <span className="flex items-center gap-1.5">
        <Dot tone={tone} live={live} />
        <span className={`text-[11.5px] text-fg-2 ${mono ? 'mono' : ''}`}>{value}</span>
      </span>
    </div>
  );
}

function useHashRoute(): [RouteId, (r: RouteId) => void] {
  const read = (): RouteId => {
    const raw = window.location.hash.replace(/^#\/?/, '');
    return (ROUTES.find((r) => r.id === raw)?.id ?? 'overview') as RouteId;
  };
  const [route, setRoute] = useState<RouteId>(read);

  useEffect(() => {
    const onHash = () => setRoute(read());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  const navigate = (r: RouteId) => {
    window.location.hash = `/${r}`;
    setRoute(r);
  };
  return [route, navigate];
}

export default function App() {
  const h = useHarness();
  const [route, navigate] = useHashRoute();

  const running = h.runs.some((r) => r.status === 'running');
  const systemTone = !h.connected ? 'danger' : running ? 'info' : 'ok';
  const systemLabel = !h.connected
    ? 'Runtime unreachable'
    : running
      ? 'Supervising'
      : 'Idle';

  return (
    <div className="flex h-full flex-col bg-canvas">
      {/* title bar */}
      <header className="flex h-12 shrink-0 items-center justify-between gap-4 border-b border-line px-4">
        <span className="text-[13.5px] font-semibold tracking-tight text-fg">
          SentinelHarness
        </span>

        <div className="flex items-center gap-5">
          <span className="hidden items-center gap-2 text-[12px] text-fg-2 md:flex">
            <span className="text-fg-3">Agent</span>
            <span className="mono">
              {h.health?.llm ? h.health.llm.model : 'offline simulation'}
            </span>
          </span>
          <span className="flex items-center gap-2 text-[12px] text-fg-2">
            <Dot tone={systemTone} live={running} />
            {systemLabel}
          </span>
        </div>
      </header>

      <div className="flex min-h-0 flex-1">
        {/* sidebar */}
        <nav className="hidden w-48 shrink-0 flex-col justify-between border-r border-line bg-panel/40 py-3 sm:flex">
          <ul className="space-y-0.5 px-2">
            {ROUTES.map((r) => {
              const active = route === r.id;
              return (
                <li key={r.id}>
                  <button
                    onClick={() => navigate(r.id)}
                    aria-current={active ? 'page' : undefined}
                    className={`relative w-full rounded-md py-2 pl-4 pr-3 text-left text-[12.5px] transition-colors ${
                      active
                        ? 'bg-white/[0.06] font-medium text-fg'
                        : 'text-fg-2 hover:bg-white/[0.03] hover:text-fg'
                    }`}
                  >
                    {/* Left accent rail marks the active destination. */}
                    <span
                      className={`absolute inset-y-1.5 left-0 w-0.5 rounded-full transition-colors ${
                        active ? 'bg-info' : 'bg-transparent'
                      }`}
                      aria-hidden
                    />
                    {r.label}
                  </button>
                </li>
              );
            })}
          </ul>

          <div className="space-y-2 px-4 pt-4">
            <StatusPill
              label="Runtime"
              value={systemLabel}
              tone={systemTone}
              live={running}
            />
            <StatusPill
              label="Audit"
              value={h.health?.auditStore ?? '—'}
              tone="neutral"
              mono
            />
          </div>
        </nav>

        {/* mobile nav */}
        <nav className="fixed inset-x-0 bottom-0 z-10 flex border-t border-line bg-panel sm:hidden">
          {ROUTES.map((r) => (
            <button
              key={r.id}
              onClick={() => navigate(r.id)}
              className={`flex-1 py-2.5 text-[12px] ${
                route === r.id ? 'text-fg' : 'text-fg-3'
              }`}
            >
              {r.label}
            </button>
          ))}
        </nav>

        {/* content */}
        <main className="min-w-0 flex-1 overflow-y-auto p-4 pb-16 sm:pb-4">
          <div className="mx-auto max-w-[1280px] space-y-3">
            {!h.reachable && !h.loading && (
              <div
                role="alert"
                className="rounded-lg border border-danger/40 bg-danger-dim px-4 py-3"
              >
                <p className="text-[13px] font-medium text-danger">
                  Can&rsquo;t reach the harness runtime on{' '}
                  <span className="mono">:8787</span>
                </p>
                <p className="mt-1 text-[12.5px] text-fg-2">
                  Start it with <span className="mono">npm run dev</span> in{' '}
                  <span className="mono">server/</span>, then reload. The console has
                  nothing to show until the runtime responds.
                </p>
              </div>
            )}
            {h.loading ? (
              <LoadingSkeleton />
            ) : (
              <>
                {route === 'overview' && (
                  <OverviewPage
                    h={h}
                    onViewAudit={() => navigate('audit')}
                    onAllScenarios={() => navigate('scenarios')}
                  />
                )}
                {route === 'runs' && (
                  <RunsPage h={h} onOpenRun={() => navigate('overview')} />
                )}
                {route === 'scenarios' && (
                  <ScenariosPage h={h} onOpenRun={() => navigate('overview')} />
                )}
                {route === 'audit' && <AuditPage h={h} />}
                {route === 'policy' && <PolicyPage h={h} />}
              </>
            )}
          </div>
        </main>
      </div>
    </div>
  );
}
