import { useEffect, useMemo, useState } from 'react';
import {
  AgentsPage,
  AuditPage,
  IncidentsPage,
  ObservabilityPage,
  OverviewPage,
  PolicyPage,
  RunsPage,
  ServersPage,
  TestsPage,
  ToolCallsPage,
} from './pages';
import { CommandPalette } from './components/CommandPalette';
import { Dot } from './components/ui';
import { deriveIncidents } from './derive';
import { useHarness } from './useHarness';

/**
 * Application shell: top bar, grouped sidebar, content pane.
 *
 * Routing is hash-based and dependency-free. Navigation is grouped by the
 * question each destination answers — what is happening now, what did the
 * agents do, what governs them — rather than listing every page flat.
 *
 * There is deliberately no Environments or Deployments section: this runtime
 * has one environment and nothing deploys, and a nav item that opens an
 * invented screen is worse than an absent one.
 */

const NAV = [
  {
    group: null,
    items: [
      { id: 'overview', label: 'Overview' },
      { id: 'runs', label: 'Live Runs' },
      { id: 'calls', label: 'Tool Calls' },
      { id: 'incidents', label: 'Incidents' },
    ],
  },
  {
    group: 'Supervision',
    items: [
      { id: 'policy', label: 'Policies' },
      { id: 'agents', label: 'Agents' },
      { id: 'servers', label: 'MCP Servers' },
    ],
  },
  {
    group: 'Evidence',
    items: [
      { id: 'tests', label: 'Tests' },
      { id: 'observability', label: 'Observability' },
      { id: 'audit', label: 'Audit Log' },
    ],
  },
] as const;

const ROUTE_IDS = NAV.flatMap((g) => g.items.map((i) => i.id));
export type RouteId = (typeof NAV)[number]['items'][number]['id'];

/** Flat list for the palette and for route validation. */
export const ROUTES = NAV.flatMap((g) =>
  g.items.map((i) => ({ id: i.id as RouteId, label: i.label })),
);


/**
 * Navigation glyphs. One system: 16px box, 1.5 stroke, no fills, no colour of
 * their own — they inherit the label's colour so the active state is carried
 * once rather than twice. Each is a literal picture of the noun, which is why
 * there is no icon for an abstract group heading.
 */
const ICON: Record<string, JSX.Element> = {
  overview: (
    <>
      <rect x="2.5" y="2.5" width="4.5" height="4.5" rx="1" />
      <rect x="9" y="2.5" width="4.5" height="4.5" rx="1" />
      <rect x="2.5" y="9" width="4.5" height="4.5" rx="1" />
      <rect x="9" y="9" width="4.5" height="4.5" rx="1" />
    </>
  ),
  runs: (
    <>
      <circle cx="8" cy="8" r="5.5" />
      <path d="M8 5v3l2 1.5" strokeLinecap="round" />
    </>
  ),
  calls: (
    <>
      <path d="M6 4 2.5 8 6 12" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M10 4l3.5 4-3.5 4" strokeLinecap="round" strokeLinejoin="round" />
    </>
  ),
  incidents: (
    <>
      <path d="M8 2.8 14 13H2z" strokeLinejoin="round" />
      <path d="M8 6.6v2.8" strokeLinecap="round" />
      <path d="M8 11.2h.01" strokeLinecap="round" />
    </>
  ),
  policy: (
    <>
      <path d="M8 2.5 13 4.6v4c0 2.8-2 4.6-5 5.4-3-.8-5-2.6-5-5.4v-4z" strokeLinejoin="round" />
      <path d="M5.9 8.2 7.4 9.7l3-3.2" strokeLinecap="round" strokeLinejoin="round" />
    </>
  ),
  agents: (
    <>
      <circle cx="8" cy="5.4" r="2.4" />
      <path d="M3 13.2c0-2.4 2.2-3.8 5-3.8s5 1.4 5 3.8" strokeLinecap="round" />
    </>
  ),
  servers: (
    <>
      <rect x="2.5" y="3" width="11" height="4" rx="1" />
      <rect x="2.5" y="9" width="11" height="4" rx="1" />
      <path d="M5 5h.01M5 11h.01" strokeLinecap="round" />
    </>
  ),
  tests: (
    <>
      <path d="M6.4 2.5v4L3 12.2A1 1 0 0 0 3.9 13.7h8.2A1 1 0 0 0 13 12.2L9.6 6.5v-4" strokeLinejoin="round" />
      <path d="M5.6 2.5h4.8" strokeLinecap="round" />
    </>
  ),
  observability: (
    <>
      <path d="M2.5 11.5 6 7.4l2.6 2.4 4.9-5.6" strokeLinecap="round" strokeLinejoin="round" />
    </>
  ),
  audit: (
    <>
      <path d="M4 2.5h5.6L13 5.9v7.6a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-10a1 1 0 0 1 1-1z" strokeLinejoin="round" />
      <path d="M9.4 2.6v3.3H12.8" strokeLinejoin="round" />
      <path d="M5.6 9.4h4.8M5.6 11.6h3" strokeLinecap="round" />
    </>
  ),
};

function NavIcon({ id }: { id: string }) {
  return (
    <svg
      viewBox="0 0 16 16"
      className="h-3.5 w-3.5 shrink-0"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      aria-hidden
    >
      {ICON[id]}
    </svg>
  );
}

/**
 * Shape-matched skeleton for the first paint: metric strip, then the primary
 * panel. Matches the real layout so nothing jumps when data lands.
 */
function LoadingSkeleton() {
  return (
    <div className="space-y-3" aria-hidden>
      <div className="grid grid-cols-2 gap-px overflow-hidden rounded-md border border-line bg-line lg:grid-cols-6">
        {Array.from({ length: 6 }).map((_, i) => (
          <div key={i} className="bg-panel px-3 py-2.5">
            <div className="h-2.5 w-16 rounded-sm bg-raised" />
            <div className="mt-2 h-5 w-10 rounded-sm bg-raised" />
          </div>
        ))}
      </div>
      <div className="rounded-md border border-line bg-panel">
        <div className="border-b border-line px-4 py-3">
          <div className="h-3.5 w-40 rounded-sm bg-raised" />
        </div>
        <div className="space-y-2 p-4">
          {Array.from({ length: 8 }).map((_, i) => (
            <div key={i} className="h-7 rounded-sm bg-raised" />
          ))}
        </div>
      </div>
    </div>
  );
}

function useHashRoute(): [RouteId, (r: RouteId) => void] {
  const read = (): RouteId => {
    // Strip the query string before matching. Screen filters are URL-synced, so
    // the hash becomes `#/incidents?severity=critical` — matching the whole
    // thing against the route list failed and silently bounced to Overview,
    // which looked exactly like the filter returning no results.
    const raw = window.location.hash.replace(/^#\/?/, '').split('?')[0] ?? '';
    return (ROUTE_IDS as readonly string[]).includes(raw)
      ? (raw as RouteId)
      : 'overview';
  };
  const [route, setRoute] = useState<RouteId>(read);

  useEffect(() => {
    const onHash = () => setRoute(read());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  const navigate = (r: RouteId) => {
    // Filters belong to the screen that set them, so they are dropped on the
    // way out rather than leaking into the next screen's query string.
    window.location.hash = `/${r}`;
    setRoute(r);
  };
  return [route, navigate];
}

export default function App() {
  const h = useHarness();
  const [route, navigate] = useHashRoute();
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(
    () => localStorage.getItem('sentinel:nav') === 'collapsed',
  );
  const toggleNav = () => {
    setCollapsed((c) => {
      localStorage.setItem('sentinel:nav', c ? 'open' : 'collapsed');
      return !c;
    });
  };

  // ⌘K / Ctrl-K anywhere. Ignored while typing so it never steals a keystroke
  // from the audit filter.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      const typing =
        el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable);
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((v) => !v);
      } else if (e.key === 'Escape') {
        setPaletteOpen(false);
      } else if (!typing && e.key === '/') {
        e.preventDefault();
        setPaletteOpen(true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const openIncidents = useMemo(
    () => deriveIncidents(h.runs).filter((i) => i.status === 'open').length,
    [h.runs],
  );

  const running = h.runs.some((r) => r.status === 'running');
  const systemTone = !h.connected ? 'danger' : running ? 'info' : 'ok';
  const systemLabel = !h.connected
    ? 'Runtime unreachable'
    : running
      ? 'Supervising'
      : 'Sentinel operational';

  return (
    <div className="flex h-full flex-col bg-canvas">
      {/* ------------------------------------------------------------ top bar */}
      <header className="flex h-11 shrink-0 items-center gap-3 border-b border-line px-3">
        <span className="flex items-center gap-2 pr-1 text-[13px] font-semibold tracking-tight text-fg">
          Sentinel
        </span>

        {/* Environment is real: this runtime is local and singular. Labelling it
            "Production" would be the first lie on the screen. */}
        <span className="hidden items-center gap-1.5 rounded border border-line bg-raised px-2 py-0.5 text-[11px] text-fg-2 sm:inline-flex">
          <Dot tone="info" />
          local runtime
        </span>

        <button
          onClick={() => setPaletteOpen(true)}
          className="ml-auto flex h-7 min-w-0 items-center gap-2 rounded border border-line bg-raised px-2.5 text-[12px] text-fg-3 transition-colors hover:border-line-strong hover:text-fg-2 focus:outline-none focus-visible:ring-1 focus-visible:ring-info"
        >
          <span className="truncate">Search runs, tools, scenarios</span>
          <kbd className="mono hidden rounded border border-line bg-panel px-1 text-[10px] text-fg-3 sm:inline">
            ⌘K
          </kbd>
        </button>

        <a
          href="#/incidents"
          onClick={() => navigate('incidents')}
          className="flex h-7 items-center gap-1.5 rounded border border-line px-2 text-[12px] text-fg-2 no-underline transition-colors hover:border-line-strong"
          title={`${openIncidents} incident${openIncidents === 1 ? '' : 's'} awaiting review`}
        >
          <Dot tone={openIncidents ? 'warn' : 'neutral'} />
          <span className="tnum">{openIncidents}</span>
        </a>

        <span className="hidden items-center gap-2 text-[11.5px] text-fg-2 md:flex">
          <span className="text-fg-3">Model</span>
          <span className="mono">{h.health?.llm?.model ?? 'not configured'}</span>
        </span>
      </header>

      <div className="flex min-h-0 flex-1">
        {/* ----------------------------------------------------------- sidebar */}
        <nav
          className={`hidden shrink-0 flex-col justify-between border-r border-line py-2 transition-[width] duration-150 sm:flex ${
            collapsed ? 'w-[46px]' : 'w-[188px]'
          }`}
        >
          <div className={collapsed ? 'space-y-3' : 'space-y-3 pr-2'}>
            {NAV.map((group) => (
              <div key={group.group ?? 'primary'}>
                {group.group &&
                  (collapsed ? (
                    <div className="mx-2 my-2 border-t border-line" aria-hidden />
                  ) : (
                    <p className="px-3 pb-1 pt-2 text-[10.5px] font-medium uppercase tracking-[0.08em] text-fg-3">
                      {group.group}
                    </p>
                  ))}
                <ul className="space-y-px">
                  {group.items.map((item) => {
                    const active = route === item.id;
                    return (
                      <li key={item.id}>
                        <button
                          onClick={() => navigate(item.id as RouteId)}
                          aria-current={active ? 'page' : undefined}
                          title={collapsed ? item.label : undefined}
                          className={`relative flex w-full items-center gap-2 border-l-2 py-[5px] pr-2 text-left text-[12.5px] leading-[1.35] transition-colors focus:outline-none focus-visible:ring-1 focus-visible:ring-info ${
                            collapsed ? 'justify-center pl-1.5' : 'pl-2'
                          } ${
                            active
                              ? 'border-l-fg bg-white/[0.035] font-medium text-fg'
                              : 'border-l-transparent text-fg-2 hover:bg-white/[0.02] hover:text-fg'
                          }`}
                        >
                          <span className={active ? 'text-fg' : 'text-fg-3'}>
                            <NavIcon id={item.id} />
                          </span>
                          {!collapsed && item.label}
                          {item.id === 'incidents' && openIncidents > 0 && (
                            <span
                              className={`mono tnum ml-auto rounded-sm px-1 text-[10.5px] leading-[1.45] ${
                                openIncidents > 0
                                  ? 'bg-danger/15 text-danger'
                                  : 'text-fg-3'
                              }`}
                            >
                              {openIncidents}
                            </span>
                          )}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))}
          </div>

          {/* system status */}
          <div className="space-y-1.5 border-t border-line px-3 pt-3">
            <button
              onClick={toggleNav}
              aria-label={collapsed ? 'Expand navigation' : 'Collapse navigation'}
              className="mb-1 flex w-full items-center gap-2 text-[11px] text-fg-3 transition-colors hover:text-fg-2"
            >
              <svg viewBox="0 0 16 16" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden>
                <path d={collapsed ? 'M6 3.5 10.5 8 6 12.5' : 'M10 3.5 5.5 8 10 12.5'} strokeLinecap="round" strokeLinejoin="round" />
              </svg>
              {!collapsed && 'Collapse'}
            </button>
            <span className="flex items-center gap-2 text-[11.5px] text-fg-2">
              <Dot tone={systemTone} live={running} />
              {!collapsed && systemLabel}
            </span>
            {!collapsed && (
              <>
                <span className="flex items-center justify-between text-[11px] text-fg-3">
                  <span>Audit store</span>
                  <span className="mono">{h.health?.auditStore ?? '—'}</span>
                </span>
                <span className="flex items-center justify-between text-[11px] text-fg-3">
                  <span>MCP</span>
                  <span className="mono">{h.health?.mcp ? 'connected' : 'none'}</span>
                </span>
              </>
            )}
          </div>
        </nav>

        {/* mobile nav — the four that answer "what is happening now" */}
        <nav className="fixed inset-x-0 bottom-0 z-10 flex border-t border-line bg-panel sm:hidden">
          {ROUTES.slice(0, 4).map((r) => (
            <button
              key={r.id}
              onClick={() => navigate(r.id)}
              aria-current={route === r.id ? 'page' : undefined}
              className={`flex-1 py-2.5 text-[11.5px] ${
                route === r.id ? 'font-medium text-fg' : 'text-fg-3'
              }`}
            >
              {r.label}
            </button>
          ))}
        </nav>

        {/* ----------------------------------------------------------- content */}
        <main className="min-w-0 flex-1 overflow-y-auto p-3 pb-16 sm:pb-3">
          <div className="mx-auto max-w-[1400px] space-y-3">
            {!h.reachable && !h.loading && (
              <div
                role="alert"
                className="rounded-md border border-danger/40 bg-danger-dim px-4 py-3"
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
                    onAllScenarios={() => navigate('tests')}
                  />
                )}
                {route === 'runs' && (
                  <RunsPage h={h} onOpenRun={() => navigate('overview')} />
                )}
                {route === 'calls' && <ToolCallsPage h={h} />}
                {route === 'incidents' && (
                  <IncidentsPage h={h} onOpenRun={() => navigate('overview')} />
                )}
                {route === 'policy' && <PolicyPage h={h} />}
                {route === 'agents' && <AgentsPage h={h} />}
                {route === 'servers' && <ServersPage h={h} />}
                {route === 'tests' && (
                  <TestsPage h={h} onOpenRun={() => navigate('overview')} />
                )}
                {route === 'observability' && <ObservabilityPage h={h} />}
                {route === 'audit' && <AuditPage h={h} />}
              </>
            )}
          </div>
        </main>
      </div>

      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        h={h}
        onNavigate={(r) => navigate(r)}
      />
    </div>
  );
}
