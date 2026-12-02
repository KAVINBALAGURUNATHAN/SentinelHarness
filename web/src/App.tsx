import { useEffect, useState, type ReactNode } from 'react';
import {
  AgentsPage,
  AuditPage,
  ObservabilityPage,
  OverviewPage,
  PolicyPage,
  ServersPage,
  TestsPage,
  ToolCallsPage,
} from './pages';
import { CommandPalette } from './components/CommandPalette';
import { EvaluationPage } from './evaluation';
import { ReviewInbox, RunsInbox } from './inbox';
import { Dot } from './components/ui';
import { useHarness, type Harness } from './useHarness';

/**
 * Application shell: top bar, sidebar, content pane.
 *
 * The sidebar carries five destinations — what a first-time visitor needs to
 * understand the product: what it is (Overview), what the agents did (Runs),
 * what is waiting on a person (Needs review), the rules everything is checked
 * against (Policy), and how well those rules measure up (Evaluation). The deeper screens still exist and keep their
 * routes; they are reached from the command palette and from links where they
 * belong (a run links to its audit trail, for example), not from the nav.
 *
 * Routing is hash-based and dependency-free.
 */

/** Primary destinations, shown in the sidebar. */
const PRIMARY = [
  { id: 'overview', label: 'Overview' },
  { id: 'runs', label: 'Runs' },
  { id: 'incidents', label: 'Needs review' },
  { id: 'policy', label: 'Policy' },
  { id: 'evaluation', label: 'Evaluation' },
] as const;

/** Secondary screens: routable and in the palette, not in the sidebar. */
const SECONDARY = [
  { id: 'calls', label: 'Tool calls' },
  { id: 'audit', label: 'Audit log' },
  { id: 'agents', label: 'Agents' },
  { id: 'servers', label: 'MCP servers' },
  { id: 'tests', label: 'Tests' },
  { id: 'observability', label: 'Observability' },
] as const;

export type RouteId =
  | (typeof PRIMARY)[number]['id']
  | (typeof SECONDARY)[number]['id'];

/** Flat list for the palette and for route validation. */
export const ROUTES: { id: RouteId; label: string }[] = [...PRIMARY, ...SECONDARY];
const ROUTE_IDS = ROUTES.map((r) => r.id);

/** Deep link to one run's detail view. */
export function runHref(id: string) {
  return `#/runs?run=${encodeURIComponent(id)}`;
}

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
  evaluation: (
    <>
      <path d="M2.5 13.5h11" strokeLinecap="round" />
      <path d="M4.5 11V8M8 11V4.5M11.5 11V6.5" strokeLinecap="round" />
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
    <div className="space-y-4" aria-hidden>
      <div className="grid grid-cols-2 gap-px overflow-hidden rounded-md border border-line bg-line lg:grid-cols-4">
        {Array.from({ length: 4 }).map((_, i) => (
          <div key={i} className="bg-panel px-4 py-3">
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

  // ⌘K / Ctrl-K anywhere. Ignored while typing so it never steals a keystroke
  // from a filter box.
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

  /** Open one run's detail page. */
  const openRun = (id: string) => {
    h.selectRun(id);
    window.location.hash = runHref(id).slice(1);
  };

  // The review badge counts the population it names: runs awaiting review in
  // the whole store, from /api/stats. Counting the loaded page of runs here
  // showed 4 beside a store-wide "Awaiting review" of 41. When the store totals
  // are unavailable there is no truthful total, so no badge is shown.
  const awaitingReview = h.stats.lifetime ? h.stats.review : null;

  const inbox = route === 'runs' || route === 'incidents';
  const unreachable = !h.reachable && !h.loading && (
    <div role="alert" className={`rounded-md border border-danger/40 bg-danger-dim px-4 py-3 ${inbox ? 'm-4 mb-0' : ''}`}>
      <p className="text-[14px] font-medium text-danger">
        Can&rsquo;t reach the harness runtime on <span className="mono">:8787</span>
      </p>
      <p className="mt-1 text-[13.5px] text-fg-2">
        Start it with <span className="mono">npm run dev</span> in <span className="mono">server/</span>,
        then reload. The console has nothing to show until the runtime responds.
      </p>
    </div>
  );

  const systemTone = !h.connected ? 'danger' : 'ok';
  const systemLabel = !h.connected ? 'Runtime unreachable' : 'Runtime connected';

  return (
    <div className="flex h-full flex-col bg-canvas">
      {/* ------------------------------------------------------------ top bar */}
      <header className="flex h-12 shrink-0 items-center gap-3 border-b border-line bg-panel px-4">
        <span className="text-[14px] font-semibold text-fg">Sentinel</span>

        <button
          onClick={() => setPaletteOpen(true)}
          className="ml-auto flex h-8 w-full min-w-0 max-w-[320px] items-center gap-2 rounded-md border border-line bg-raised px-2.5 text-[13px] text-fg-3 transition-colors hover:border-line-strong hover:text-fg-2 focus:outline-none focus-visible:ring-1 focus-visible:ring-info"
        >
          <svg
            viewBox="0 0 16 16"
            className="h-3.5 w-3.5 shrink-0"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            aria-hidden
          >
            <circle cx="7" cy="7" r="4.25" />
            <path d="M10.2 10.2 14 14" strokeLinecap="round" />
          </svg>
          <span className="flex-1 truncate text-left">Search pages and scenarios</span>
          <kbd className="hidden rounded-sm border border-line px-1 text-[12px] leading-[18px] text-fg-3 sm:inline">
            ⌘K
          </kbd>
        </button>

        <span className="hidden items-center gap-2 border-l border-line pl-3 text-[13px] md:flex">
          <span className="text-fg-3">Model</span>
          {h.health?.llm?.model ? (
            <span className="mono text-[12px] text-fg-2">{h.health.llm.model}</span>
          ) : (
            <span className="text-fg-3">Not configured</span>
          )}
        </span>
      </header>

      <div className="flex min-h-0 flex-1">
        {/* ----------------------------------------------------------- sidebar */}
        {/* Icon rail, 56px in the layout. Hovering or tabbing into it widens
            it over the page to show labels and system status, so the content
            never reflows. */}
        <nav className="group/nav relative hidden w-14 shrink-0 sm:block" aria-label="Primary">
          <div className="absolute inset-y-0 left-0 z-30 flex w-14 flex-col justify-between overflow-hidden border-r border-line bg-panel py-2 transition-[width] duration-150 group-hover/nav:w-[216px] group-focus-within/nav:w-[216px] motion-reduce:transition-none">
            <div className="min-h-0 overflow-y-auto overflow-x-hidden">
              <ul className="space-y-0.5 px-2">
                {PRIMARY.map((item) => {
                  const active = route === item.id;
                  return (
                    <li key={item.id}>
                      <button
                        onClick={() => navigate(item.id)}
                        aria-current={active ? 'page' : undefined}
                        aria-label={item.label}
                        title={item.label}
                        className={`relative flex h-9 w-full items-center gap-3 rounded-md px-[12px] text-left text-[13.5px] transition-colors focus:outline-none focus-visible:ring-1 focus-visible:ring-info ${
                          active
                            ? 'bg-white/[0.07] font-medium text-fg'
                            : 'text-fg-2 hover:bg-white/[0.04] hover:text-fg'
                        }`}
                      >
                        <span className={active ? 'text-fg' : 'text-fg-3'}>
                          <NavIcon id={item.id} />
                        </span>
                        <span className="whitespace-nowrap opacity-0 transition-opacity duration-150 group-hover/nav:opacity-100 group-focus-within/nav:opacity-100">
                          {item.label}
                        </span>
                        {item.id === 'incidents' && !!awaitingReview && (
                          <span
                            data-testid="review-badge"
                            title={`${awaitingReview.toLocaleString()} runs awaiting review, across all runs`}
                            className="tnum absolute left-[22px] top-[3px] min-w-[16px] rounded-full border border-warn/30 bg-warn-dim px-1 text-center text-[10.5px] font-medium leading-[14px] text-warn group-hover/nav:static group-hover/nav:ml-auto group-focus-within/nav:static group-focus-within/nav:ml-auto"
                          >
                            {awaitingReview.toLocaleString()}
                          </span>
                        )}
                      </button>
                    </li>
                  );
                })}
              </ul>
              <div className="w-[216px] opacity-0 transition-opacity duration-150 group-hover/nav:opacity-100 group-focus-within/nav:opacity-100">
                <SystemStatus h={h} />
              </div>
            </div>

            <div className="flex h-9 items-center gap-3 border-t border-line px-[22px] pt-2" title={systemLabel}>
              <Dot tone={systemTone} />
              <span className="whitespace-nowrap text-[12px] text-fg-3 opacity-0 transition-opacity duration-150 group-hover/nav:opacity-100 group-focus-within/nav:opacity-100">
                {systemLabel}
              </span>
            </div>
          </div>
        </nav>

        {/* mobile nav — the same five */}
        <nav className="fixed inset-x-0 bottom-0 z-10 flex border-t border-line bg-panel sm:hidden">
          {PRIMARY.map((r) => (
            <button
              key={r.id}
              onClick={() => navigate(r.id)}
              aria-current={route === r.id ? 'page' : undefined}
              className={`flex-1 whitespace-nowrap py-2.5 text-[12.5px] ${
                route === r.id ? 'font-medium text-fg' : 'text-fg-3'
              }`}
            >
              {/* Five across at 375px: the long label gets its short form. */}
              {r.id === 'incidents' ? 'Review' : r.label}
            </button>
          ))}
        </nav>

        {/* ----------------------------------------------------------- content */}
        {inbox ? (
          // Runs and Needs review are split inboxes: each pane scrolls on its
          // own, so the content area itself does not.
          <main className="flex min-w-0 flex-1 flex-col overflow-hidden">
            {unreachable}
            <div className="min-h-0 flex-1">
              {h.loading ? (
                <div className="p-4 sm:p-6">
                  <LoadingSkeleton />
                </div>
              ) : route === 'runs' ? (
                <RunsInbox h={h} onOpenRun={openRun} onNavigate={navigate} />
              ) : (
                <ReviewInbox h={h} onOpenRun={openRun} onNavigate={navigate} />
              )}
            </div>
          </main>
        ) : (
          <main className="min-w-0 flex-1 overflow-y-auto p-4 pb-16 sm:p-6 sm:pb-6">
            <div className="mx-auto max-w-[1280px] space-y-4">
              {unreachable}
              {h.loading ? (
                <LoadingSkeleton />
              ) : (
                <>
                  {route === 'overview' && (
                    <OverviewPage h={h} onOpenRun={openRun} onNavigate={navigate} />
                  )}
                  {route === 'calls' && <ToolCallsPage h={h} />}
                  {route === 'policy' && <PolicyPage h={h} />}
                  {route === 'evaluation' && <EvaluationPage />}
                  {route === 'agents' && <AgentsPage h={h} />}
                  {route === 'servers' && <ServersPage h={h} />}
                  {route === 'tests' && <TestsPage h={h} onOpenRun={openRun} />}
                  {route === 'observability' && <ObservabilityPage h={h} />}
                  {route === 'audit' && <AuditPage h={h} />}
                </>
              )}
            </div>
          </main>
        )}
      </div>

      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        h={h}
        onNavigate={(r) => navigate(r)}
        onOpenRun={openRun}
      />
    </div>
  );
}

/**
 * What the runtime reported about itself, so a visitor can see this is a live
 * system. Every value comes from /api/health or /api/stats; rows whose data
 * the backend didn't supply are left out rather than guessed.
 */
function SystemStatus({ h }: { h: Harness }) {
  const health = h.health;
  if (!health) return null;
  const rows: { label: string; value: ReactNode; title?: string }[] = [
    {
      label: 'Model',
      value: health.llm ? <span className="mono">{health.llm.model.split('/').pop()}</span> : 'Simulated only',
      title: health.llm ? `${health.llm.provider} / ${health.llm.model}` : 'No model key configured',
    },
  ];
  // Count every connected server, not just the bundled one.
  const servers = health.mcpServers ?? (health.mcp ? [{ id: 'mcp', ...health.mcp }] : []);
  if (servers.length) {
    const tools = servers.reduce((n, s) => n + s.tools.length, 0);
    const blocked = servers.reduce((n, s) => n + s.blocked.length, 0);
    rows.push({
      label: 'MCP tools',
      value: `${tools} · ${blocked} blocked`,
      title: servers.map((s) => `${s.server}: ${s.tools.length} tools`).join(', '),
    });
  }
  rows.push({
    label: 'Retries',
    value: `up to ${health.policy.maxRetries}`,
    title: 'Corrective retries allowed before a run is escalated',
  });
  rows.push({ label: 'Audit store', value: <span className="mono">{health.auditStore}</span> });
  if (h.stats.lifetime) {
    rows.push({ label: 'Runs', value: h.stats.runs.toLocaleString(), title: 'Supervised runs in the audit store' });
  }
  return (
    <section aria-label="System status" className="mx-2 mt-6 border-t border-line pt-3">
      <p className="px-2 pb-1.5 text-[12px] font-medium text-fg-3">System</p>
      <dl className="space-y-1 px-2 text-[12px]">
        {rows.map((r) => (
          <div key={r.label} className="flex items-baseline justify-between gap-2" title={r.title}>
            <dt className="shrink-0 text-fg-3">{r.label}</dt>
            <dd className="tnum min-w-0 truncate text-right text-fg-2">{r.value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
