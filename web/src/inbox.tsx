import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { api } from './api';
import type { RouteId } from './App';
import { RunView } from './components/RunView';
import {
  DataTable,
  Dot,
  EmptyState,
  StatusIndicator,
  clockTime,
  ms,
  STATUS_LABEL,
  STATUS_TONE,
  SearchInput,
  Segmented,
  Select,
  relTime,
  shortId,
} from './components/ui';
import { deriveIncidents, type Incident } from './derive';
import type { Run, RunStatus } from './types';
import type { Harness } from './useHarness';
import { setUrlParam, useUrlState } from './useUrlState';

/**
 * Split inbox: a compact list on the left, the selected run's full record on
 * the right. Runs and Needs review are both this shape.
 *
 * The selection lives in the URL (`#/runs?run=<id>`, `#/incidents?run=<id>`),
 * so a link opens exactly that run and Back returns to the previous one.
 * Below 1024px there is no room for two panes, so it becomes list, then
 * detail, with a back control — never two cramped columns.
 *
 * Keyboard: j / k or ↑ / ↓ move, Enter opens, Escape returns to the list on a
 * narrow screen. Moving rewrites the URL in place; opening adds a history
 * entry.
 */

const WIDE = '(min-width: 1024px)';

function useWide() {
  const [wide, setWide] = useState(() => window.matchMedia?.(WIDE).matches ?? true);
  useEffect(() => {
    const m = window.matchMedia?.(WIDE);
    if (!m) return;
    const on = () => setWide(m.matches);
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, []);
  return wide;
}

/** Whether the open detail was reached from the list in this tab (so Back can pop it). */
let openedFromList = false;

interface InboxItem {
  key: string;
  runId: string;
  group?: string;
}

function SplitInbox<T extends InboxItem>({
  title,
  meta,
  toolbar,
  notice,
  items,
  renderRow,
  rowTestId,
  empty,
  detail,
  selectedId,
  backLabel,
  onBackWide,
}: {
  /** When set, a wide screen also shows a back link above the list. */
  onBackWide?: () => void;
  title: string;
  meta?: ReactNode;
  toolbar: ReactNode;
  notice?: ReactNode;
  items: T[];
  renderRow: (item: T) => ReactNode;
  rowTestId: (item: T) => string;
  empty: ReactNode;
  detail: ReactNode;
  selectedId: string;
  backLabel: string;
}) {
  const wide = useWide();
  const listRef = useRef<HTMLUListElement>(null);
  const [cursor, setCursor] = useState(0);

  // On a wide screen something is always open: default to the first row,
  // written into the URL in place so what is shown is what a link would open.
  useEffect(() => {
    if (wide && !selectedId && items.length) setUrlParam('run', items[0]!.runId, 'replace');
  }, [wide, selectedId, items]);

  const selectedIndex = items.findIndex((i) => i.runId === selectedId);
  const active = wide ? selectedIndex : Math.min(cursor, items.length - 1);

  const focusRow = (i: number) =>
    requestAnimationFrame(() => {
      const el = listRef.current?.querySelector<HTMLElement>(`[data-index="${i}"]`);
      el?.focus();
    });

  const open = (item: T) => {
    if (item.runId === selectedId) return;
    openedFromList = !wide;
    setUrlParam('run', item.runId, 'push');
  };

  const back = () => {
    if (openedFromList) {
      openedFromList = false;
      history.back();
    } else {
      setUrlParam('run', '', 'push');
    }
  };

  // Keep a refreshed handler in a ref so the listener is registered once.
  const keyRef = useRef<(e: KeyboardEvent) => void>(() => {});
  keyRef.current = (e: KeyboardEvent) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const el = e.target as HTMLElement | null;
    if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable))
      return;
    if (document.querySelector('[role="dialog"]')) return;

    const detailOpen = !wide && !!selectedId;
    if (detailOpen) {
      if (e.key === 'Escape') {
        e.preventDefault();
        back();
      }
      return;
    }
    if (!items.length) return;
    const inList = !el || el === document.body || !!listRef.current?.contains(el);
    const down = e.key === 'j' || (e.key === 'ArrowDown' && inList);
    const up = e.key === 'k' || (e.key === 'ArrowUp' && inList);
    if (down || up) {
      e.preventDefault();
      const from = active < 0 ? (down ? -1 : items.length) : active;
      const next = Math.max(0, Math.min(items.length - 1, from + (down ? 1 : -1)));
      if (wide) setUrlParam('run', items[next]!.runId, 'replace');
      else setCursor(next);
      focusRow(next);
    } else if (e.key === 'Enter' && (!el || el === document.body)) {
      const item = items[active];
      if (item) {
        e.preventDefault();
        open(item);
      }
    }
  };
  useEffect(() => {
    const on = (e: KeyboardEvent) => keyRef.current(e);
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, []);

  // Keep the open row in view when the selection changes from outside the
  // list (a deep link, Back, or a keyboard move).
  useEffect(() => {
    if (selectedIndex < 0) return;
    listRef.current
      ?.querySelector<HTMLElement>(`[data-index="${selectedIndex}"]`)
      ?.scrollIntoView({ block: 'nearest' });
  }, [selectedIndex]);

  const showList = wide || !selectedId;
  const showDetail = wide || !!selectedId;

  let lastGroup: string | undefined;

  return (
    <div className="flex h-full min-h-0">
      {showList && (
        <aside
          className="flex min-h-0 w-full shrink-0 flex-col border-line bg-panel lg:w-[360px] lg:border-r xl:w-[400px]"
          aria-label={`${title} list`}
        >
          <div className="border-b border-line px-4 pb-2.5 pt-3">
            {wide && onBackWide && (
              <button
                type="button"
                onClick={onBackWide}
                data-testid="inbox-back-wide"
                className="mb-1.5 inline-flex items-center gap-1 text-[12.5px] text-fg-3 hover:text-fg"
              >
                <svg viewBox="0 0 16 16" className="h-3 w-3" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden>
                  <path d="M10 3.5 5.5 8 10 12.5" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
                All {title.toLowerCase()}
              </button>
            )}
            <div className="flex items-baseline justify-between gap-3">
              <h1 className="text-[15px] font-semibold text-fg">{title}</h1>
              {meta}
            </div>
            <div className="mt-2.5 flex flex-wrap items-center gap-2">{toolbar}</div>
          </div>
          {notice}
          <ul
            ref={listRef}
            role="listbox"
            aria-label={title}
            data-testid="inbox-list"
            className="min-h-0 flex-1 overflow-y-auto pb-14 sm:pb-0"
          >
            {items.length === 0 && <li>{empty}</li>}
            {items.map((item, i) => {
              const header = item.group && item.group !== lastGroup ? item.group : null;
              lastGroup = item.group;
              const selected = item.runId === selectedId;
              const isCursor = !wide && i === active;
              return (
                <li key={item.key} role="presentation">
                  {header && (
                    <div className="sticky top-0 z-[1] border-b border-line bg-panel px-4 py-1.5 text-[12px] font-medium text-fg-3">
                      {header}
                    </div>
                  )}
                  <button
                    type="button"
                    role="option"
                    aria-selected={selected}
                    data-index={i}
                    data-testid={rowTestId(item)}
                    data-row-key={item.key}
                    data-run-id={item.runId}
                    tabIndex={i === (active < 0 ? 0 : active) ? 0 : -1}
                    onClick={() => open(item)}
                    onFocus={() => !wide && setCursor(i)}
                    className={`block w-full border-b border-line/60 px-4 py-2 text-left transition-colors focus:outline-none focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-line-strong ${
                      selected
                        ? 'bg-white/[0.06]'
                        : isCursor
                          ? 'bg-white/[0.03]'
                          : 'hover:bg-white/[0.025]'
                    }`}
                  >
                    {renderRow(item)}
                  </button>
                </li>
              );
            })}
          </ul>
          <p className="hidden border-t border-line px-4 py-1.5 text-[12px] text-fg-3 lg:block">
            <Kbd>j</Kbd> <Kbd>k</Kbd> or <Kbd>↑</Kbd> <Kbd>↓</Kbd> to move · <Kbd>Enter</Kbd> to open
          </p>
        </aside>
      )}

      {showDetail && (
        <section
          className="min-h-0 min-w-0 flex-1 overflow-y-auto"
          data-testid="inbox-detail"
          aria-label="Selected run"
        >
          {!wide && (
            <div className="sticky top-0 z-10 flex h-11 items-center gap-3 border-b border-line bg-panel px-3">
              <button
                type="button"
                onClick={back}
                data-testid="inbox-back"
                className="inline-flex h-7 items-center gap-1.5 rounded-md px-1.5 text-[13px] text-fg-2 hover:bg-white/[0.04] hover:text-fg"
              >
                <svg viewBox="0 0 16 16" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden>
                  <path d="M10 3.5 5.5 8 10 12.5" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
                {backLabel}
              </button>
              <span className="mono ml-auto text-[12px] text-fg-3">{shortId(selectedId)}</span>
            </div>
          )}
          <div className="mx-auto max-w-[1040px] p-3 pb-16 sm:p-4 sm:pb-4 lg:p-5">
            {selectedId ? (
              detail
            ) : (
              <EmptyState title="Nothing selected" hint="Pick a run from the list." />
            )}
          </div>
        </section>
      )}
    </div>
  );
}

function Kbd({ children }: { children: ReactNode }) {
  return (
    <kbd className="rounded-sm border border-line px-1 text-[11px] leading-4 text-fg-3">
      {children}
    </kbd>
  );
}

/* ------------------------------------------------------------ detail pane --- */

/**
 * One run's record. Read from the loaded page when it is there, fetched by id
 * otherwise, so a deep link to an older run still opens.
 */
function RunDetailPane({
  h,
  runId,
  onOpenRun,
  onNavigate,
}: {
  h: Harness;
  runId: string;
  onOpenRun: (id: string) => void;
  onNavigate: (r: RouteId) => void;
}) {
  const loaded = h.runs.find((r) => r.id === runId) ?? null;
  const [fetched, setFetched] = useState<Run | null>(null);
  const [missing, setMissing] = useState(false);

  useEffect(() => {
    if (loaded) return;
    let live = true;
    setMissing(false);
    api
      .run(runId)
      .then((r) => live && setFetched(r))
      .catch(() => live && setMissing(true));
    return () => {
      live = false;
    };
  }, [runId, loaded]);

  const run = loaded ?? (fetched?.id === runId ? fetched : null);

  if (!run) {
    return (
      <div className="surface">
        <EmptyState
          title={missing ? 'Run not found' : 'Loading run'}
          hint={
            missing
              ? 'The runtime has no run with this id. It may have been recorded by a different store.'
              : undefined
          }
        />
      </div>
    );
  }

  return (
    <RunView
      run={run}
      onRunAgain={() => {
        void h.start(run.scenario).then((id) => id && onOpenRun(id));
      }}
      onViewAudit={() => {
        // The audit log filters by its URL, so this opens on this run alone.
        window.location.hash = `/audit?q=${encodeURIComponent(run.id)}`;
      }}
      onViewCalls={() => onNavigate('calls')}
      onDecide={(decision) => void h.review(run.id, decision)}
      busy={h.starting !== null}
    />
  );
}

/* ------------------------------------------------------------------- rows --- */

/** The backend's own label for a scenario, minus the run-mode suffix. */
function scenarioLabel(h: Harness, id: string): string {
  const s = h.scenarios.find((x) => x.id === id);
  return s ? s.label.replace(/\s*\((deterministic|Groq)\)\s*$/i, '') : '';
}

function When({ ts }: { ts: number }) {
  return (
    <time
      className="tnum shrink-0 text-[12px] text-fg-3"
      dateTime={new Date(ts).toISOString()}
      title={new Date(ts).toLocaleString()}
    >
      {relTime(ts)}
    </time>
  );
}

/* ------------------------------------------------------------------- runs --- */

const OUTCOME_FILTERS: { value: 'all' | RunStatus; label: string }[] = [
  { value: 'all', label: 'Any' },
  ...(['running', 'healthy', 'healed', 'killed', 'escalated', 'review', 'cleared'] as const).map(
    (s) => ({ value: s, label: STATUS_LABEL[s] }),
  ),
];
const OUTCOME_VALUES = OUTCOME_FILTERS.map((o) => o.value);

interface RunItem extends InboxItem {
  run: Run;
  label: string;
}

export function RunsInbox({
  h,
  onOpenRun,
  onNavigate,
}: {
  h: Harness;
  onOpenRun: (id: string) => void;
  onNavigate: (r: RouteId) => void;
}) {
  const [runId] = useUrlState<string>('run', '');
  const [query, setQuery] = useUrlState<string>('q', '');
  const [outcome, setOutcome] = useUrlState<'all' | RunStatus>('status', 'all', OUTCOME_VALUES);

  const all = useMemo<RunItem[]>(
    () =>
      h.runs.map((r) => ({ key: r.id, runId: r.id, run: r, label: scenarioLabel(h, r.scenario) })),
    [h.runs, h.scenarios],
  );
  const items = useMemo(() => {
    const q = query.trim().toLowerCase();
    return all.filter((i) => {
      if (outcome !== 'all' && i.run.status !== outcome) return false;
      if (!q) return true;
      return `${i.run.id} ${i.run.scenario} ${i.label} ${i.run.agentName}`.toLowerCase().includes(q);
    });
  }, [all, query, outcome]);

  // `h.runs` is the most recent page; the header says so rather than naming
  // the window as the whole store.
  const truncated = h.stats.runs > h.runs.length;
  const filtered = query.trim() !== '' || outcome !== 'all';
  const wide = useWide();

  const countLabel = filtered
    ? `${items.length} of ${h.runs.length}`
    : truncated
      ? `${h.runs.length} most recent of ${h.stats.runs.toLocaleString()}`
      : `${h.runs.length} runs`;

  const toolbar = (
    <>
      <SearchInput
        label="Filter runs"
        testId="runs-search"
        value={query}
        onChange={setQuery}
        placeholder="Search runs"
        className="min-w-0 flex-1"
      />
      <Select label="Outcome" testId="runs-outcome" value={outcome} onChange={setOutcome} options={OUTCOME_FILTERS} />
    </>
  );

  const emptyState = filtered ? (
    <EmptyState title="No runs match this filter" hint="Clear the filter to see every loaded run." />
  ) : (
    <EmptyState
      title="No runs yet"
      hint="Start one from Try it on the Overview, or press ⌘K and pick a scenario."
    />
  );

  // Nothing open on a wide screen: every loaded run as one full-width table.
  // Picking a row opens the split view on that run.
  if (wide && !runId) {
    return (
      <div className="h-full overflow-y-auto p-4 sm:p-6">
        <section className="surface mx-auto max-w-[1280px] overflow-hidden" aria-label="Runs">
          <div className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-3">
            <h1 className="text-[15px] font-semibold text-fg">Runs</h1>
            <span className="tnum text-[12.5px] text-fg-3" data-testid="runs-count">
              {countLabel}
            </span>
            <div className="ml-auto flex w-full max-w-[460px] items-center gap-2">{toolbar}</div>
          </div>
          <DataTable
            testId="runs-table"
            rows={items}
            rowKey={(i) => i.runId}
            onRowClick={(i) => setUrlParam('run', i.runId, 'push')}
            empty={emptyState}
            minWidth="min-w-[760px]"
            columns={[
              {
                key: 'time',
                header: 'Time',
                width: 'w-[92px]',
                cell: (i) => <span className="tnum text-fg-3">{clockTime(i.run.startedAt)}</span>,
              },
              {
                key: 'id',
                header: 'Run',
                width: 'w-[96px]',
                cell: (i) => <span className="mono text-fg-3">{shortId(i.run.id)}</span>,
              },
              {
                key: 'scenario',
                header: 'Scenario',
                cell: (i) => (
                  <span className="block min-w-0" data-testid={`runs-table-row-${i.runId}`} data-run-id={i.runId}>
                    <span className="mono block truncate text-fg">{i.run.scenario}</span>
                    {i.label && (
                      <span className="block truncate text-[12.5px] text-fg-3">{i.label}</span>
                    )}
                  </span>
                ),
              },
              {
                key: 'status',
                header: 'Status',
                width: 'w-[170px]',
                cell: (i) => <StatusIndicator status={i.run.status} />,
              },
              {
                key: 'attempts',
                header: 'Attempts',
                align: 'right',
                width: 'w-[84px]',
                cell: (i) => <span className="tnum text-fg-2">{i.run.attempts.length}</span>,
              },
              {
                key: 'interventions',
                header: 'Interventions',
                align: 'right',
                width: 'w-[112px]',
                cell: (i) => <span className="tnum text-fg-2">{i.run.interventions.length}</span>,
              },
              {
                key: 'duration',
                header: 'Duration',
                align: 'right',
                width: 'w-[92px]',
                cell: (i) => (
                  <span className="tnum text-fg-3">
                    {i.run.endedAt ? ms(i.run.endedAt - i.run.startedAt) : '—'}
                  </span>
                ),
              },
            ]}
          />
        </section>
      </div>
    );
  }

  return (
    <SplitInbox
      title="Runs"
      backLabel="Runs"
      onBackWide={() => setUrlParam('run', '', 'push')}
      meta={
        <span className="tnum text-[12px] text-fg-3" data-testid="runs-count">
          {countLabel}
        </span>
      }
      toolbar={toolbar}
      items={items}
      rowTestId={(i) => `run-row-${i.runId}`}
      selectedId={runId}
      empty={emptyState}
      renderRow={(i) => (
        <span className="block">
          <span className="flex items-center gap-2">
            <span className="mono min-w-0 truncate text-[12.5px] text-fg">{i.run.scenario}</span>
            <span className="ml-auto" />
            <When ts={i.run.startedAt} />
          </span>
          <span className="mt-0.5 flex items-center gap-2">
            <span className="min-w-0 flex-1 truncate text-[13px] text-fg-3">{i.label || i.run.agentName}</span>
            <span className="shrink-0">
              <StatusIndicator status={i.run.status} />
            </span>
          </span>
        </span>
      )}
      detail={<RunDetailPane h={h} runId={runId} onOpenRun={onOpenRun} onNavigate={onNavigate} />}
    />
  );
}

/* ----------------------------------------------------------- needs review --- */

interface ReviewItem extends InboxItem {
  incident: Incident;
}

/**
 * Needs review — every run Sentinel stopped or paused, those awaiting a
 * person first.
 *
 * Rows are derived from the loaded page of runs, so counts describing the
 * rows say they cover that page. The store-wide number awaiting review comes
 * from /api/stats and is labelled as the total; the two are never presented
 * as the same population.
 */
export function ReviewInbox({
  h,
  onOpenRun,
  onNavigate,
}: {
  h: Harness;
  onOpenRun: (id: string) => void;
  onNavigate: (r: RouteId) => void;
}) {
  const [runId] = useUrlState<string>('run', '');
  const [severity, setSeverity] = useUrlState<'all' | 'critical' | 'warning'>(
    'severity',
    'all',
    ['all', 'critical', 'warning'] as const,
  );
  const [state, setState] = useUrlState<'all' | 'open'>('state', 'all', ['all', 'open'] as const);
  const [query, setQuery] = useUrlState<string>('q', '');

  const incidents = useMemo(() => deriveIncidents(h.runs), [h.runs]);
  const openLoaded = incidents.filter((i) => i.status === 'open').length;
  const openTotal = h.stats.lifetime ? h.stats.review : null;
  const scope = `${h.runs.length} most recent runs`;

  const items = useMemo<ReviewItem[]>(() => {
    const q = query.trim().toLowerCase();
    const rows = incidents
      .filter((i) => {
        if (severity !== 'all' && i.severity !== severity) return false;
        if (state === 'open' && i.status !== 'open') return false;
        if (!q) return true;
        return `${i.id} ${i.runId} ${i.title} ${i.tool ?? ''} ${i.scenario} ${i.agentName}`
          .toLowerCase()
          .includes(q);
      })
      // Runs waiting on a person lead: they are what this page is named for.
      .sort(
        (a, b) =>
          Number(b.status === 'open') - Number(a.status === 'open') || b.detectedAt - a.detectedAt,
      );
    const waiting = rows.filter((i) => i.status === 'open').length;
    return rows.map((i) => ({
      key: i.id,
      runId: i.runId,
      incident: i,
      group:
        i.status === 'open'
          ? `Awaiting a decision · ${waiting}`
          : `Stopped or settled · ${rows.length - waiting}`,
    }));
  }, [incidents, severity, state, query]);

  const filtered = severity !== 'all' || state !== 'all' || query.trim() !== '';

  return (
    <SplitInbox
      title="Needs review"
      backLabel="Needs review"
      meta={
        openTotal !== null && (
          <span className="flex items-center gap-1.5 text-[12px] text-fg-3" data-testid="review-total" title="Runs awaiting review in the whole store">
            <Dot tone={openTotal ? 'warn' : 'neutral'} />
            <span>
              <span className="tnum font-medium text-fg-2">{openTotal.toLocaleString()}</span> awaiting
            </span>
          </span>
        )
      }
      toolbar={
        <>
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
          <div className="flex w-full items-center gap-2">
            <SearchInput
              label="Filter"
              testId="search-input"
              value={query}
              onChange={setQuery}
              placeholder="Tool, scenario or id"
              className="min-w-0 flex-1"
            />
            <span
              data-testid="incident-count"
              className="tnum shrink-0 text-[12px] text-fg-3"
              title={`Stopped or paused runs in the ${scope}`}
            >
              {items.length} of {incidents.length}
            </span>
          </div>
        </>
      }
      // Only said when it changes what the list means: some waiting runs are
      // older than the loaded page and so are not in it.
      notice={
        openTotal !== null && openTotal > openLoaded ? (
          <p className="border-b border-line px-4 py-1.5 text-[12px] text-fg-3">
            {openLoaded} of the {openTotal.toLocaleString()} awaiting review are in the {scope}; older
            ones are not listed.
          </p>
        ) : null
      }
      items={items}
      rowTestId={(i) => `incident-row-${i.key}`}
      selectedId={runId}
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
      renderRow={(i) => {
        const inc = i.incident;
        // Two short lines: what it touched, and where it stands. The full
        // title and scenario are in the tooltip, the search, and the detail.
        return (
          <span
            className="block"
            data-severity={inc.severity}
            title={`${inc.title}\n${inc.scenario}`}
          >
            <span className="flex items-center gap-2">
              {inc.tool ? (
                <span className="mono min-w-0 truncate text-[13px] text-fg" data-field="tool">
                  {inc.tool}
                </span>
              ) : (
                <span className="min-w-0 truncate text-[13px] text-fg">{inc.title}</span>
              )}
              <span className="ml-auto" />
              <When ts={inc.detectedAt} />
            </span>
            <span className="mt-1 block">
              <StatusIndicator status={inc.run.status} />
            </span>
          </span>
        );
      }}
      detail={<RunDetailPane h={h} runId={runId} onOpenRun={onOpenRun} onNavigate={onNavigate} />}
    />
  );
}
