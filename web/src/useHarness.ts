import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, API_BASE } from './api';
import type {
  HarnessEvent,
  Health,
  Intervention,
  Run,
  Scenario,
  ReviewDecision,
  Stats,
  ToolInfo,
} from './types';

/**
 * Single source of runtime state for the whole console.
 *
 * Unchanged from the previous implementation on purpose: the SSE contract and
 * the REST calls work, so the redesign is presentation-only. One EventSource is
 * shared by every page rather than one per view.
 */
export function useHarness() {
  const [health, setHealth] = useState<Health | null>(null);
  const [scenarios, setScenarios] = useState<Scenario[]>([]);
  // 'loading' also covers a free-tier host waking up (can take ~50 s).
  const [scenariosStatus, setScenariosStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [runs, setRuns] = useState<Run[]>([]);
  const [audit, setAudit] = useState<Intervention[]>([]);
  const [totals, setTotals] = useState<Stats | null>(null);
  const [tools, setTools] = useState<ToolInfo[]>([]);
  const [feed, setFeed] = useState<HarnessEvent[]>([]);
  const [connected, setConnected] = useState(false);
  const [starting, setStarting] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [reachable, setReachable] = useState(true);

  const followLatest = useRef(true);

  useEffect(() => {
    let done = false;
    api
      .health()
      .then((h) => {
        setHealth(h);
        setReachable(true);
      })
      .catch(() => {
        setHealth(null);
        setReachable(false);
      })
      .finally(() => {
        if (!done) setLoading(false);
      });
    // Retry while the server wakes up instead of reporting it missing on the first failure.
    const loadScenarios = (attempt: number) => {
      api
        .scenarios()
        .then((list) => {
          if (done) return;
          setScenarios(list);
          setScenariosStatus('ready');
        })
        .catch(() => {
          if (done) return;
          if (attempt < 12) window.setTimeout(() => loadScenarios(attempt + 1), 5000);
          else setScenariosStatus('error');
        });
    };
    loadScenarios(0);
    api.runs().then(setRuns).catch(() => setRuns([]));
    api.audit().then(setAudit).catch(() => setAudit([]));
    api.stats().then(setTotals).catch(() => setTotals(null));
    api.tools().then(setTools).catch(() => setTools([]));
    return () => {
      done = true;
    };
  }, []);

  const upsertRun = useCallback((run: Run) => {
    setRuns((prev) =>
      [run, ...prev.filter((r) => r.id !== run.id)].sort(
        (a, b) => b.startedAt - a.startedAt,
      ),
    );
  }, []);

  useEffect(() => {
    const es = new EventSource(`${API_BASE}/api/stream`);
    es.onopen = () => setConnected(true);
    es.onerror = () => setConnected(false);
    es.onmessage = (msg) => {
      const event = JSON.parse(msg.data) as HarnessEvent;
      setFeed((prev) => [event, ...prev].slice(0, 300));

      if (
        event.type === 'run:started' ||
        event.type === 'run:updated' ||
        event.type === 'run:finished'
      ) {
        upsertRun(event.payload as Run);
        if (event.type === 'run:started' && followLatest.current) {
          setSelectedId(event.runId);
        }
      } else {
        api.run(event.runId).then(upsertRun).catch(() => {});
      }

      if (event.type === 'intervention') {
        setAudit((prev) => [event.payload as Intervention, ...prev]);
      }

      // Re-read the store totals once a run settles. Without this the KPI strip
      // sits frozen while a judge watches a run they just started complete,
      // which reads as a broken dashboard rather than a cached one.
      if (event.type === 'run:finished') {
        api.stats().then(setTotals).catch(() => {});
      }
    };
    return () => es.close();
  }, [upsertRun]);

  const selectRun = useCallback((id: string) => {
    followLatest.current = false;
    setSelectedId(id);
  }, []);

  const start = useCallback(async (scenarioId: string) => {
    setStarting(scenarioId);
    setError(null);
    followLatest.current = true;
    try {
      const { runId } = await api.start(scenarioId);
      setSelectedId(runId);
      return runId;
    } catch (err) {
      setError((err as Error).message);
      return null;
    } finally {
      setStarting(null);
    }
  }, []);

  /** Human resolves a held run: confirm the violation, or clear it. */
  const review = useCallback(
    async (id: string, decision: ReviewDecision, note?: string) => {
      setError(null);
      try {
        const updated = await api.review(id, decision, note);
        upsertRun(updated);
        return updated;
      } catch (err) {
        setError((err as Error).message);
        return null;
      }
    },
    [upsertRun],
  );

  const currentRun = useMemo(
    () => runs.find((r) => r.id === selectedId) ?? runs[0] ?? null,
    [runs, selectedId],
  );

  // Lifetime totals come from the store, not from `runs` — that array is the
  // most recent page, so counting it capped every KPI at the page size and
  // reported 50 supervised executions against a store holding 478. Falls back
  // to the page only when the endpoint is unreachable, so the strip degrades to
  // an undercount rather than to nothing.
  const stats = useMemo(() => {
    const by = totals?.byStatus ?? {};
    const from = (...keys: string[]) =>
      totals
        ? keys.reduce((n, k) => n + (by[k] ?? 0), 0)
        : runs.filter((r) => keys.includes(r.status)).length;
    return {
      runs: totals?.runs ?? runs.length,
      interventions:
        totals?.interventions ?? runs.reduce((n, r) => n + r.interventions.length, 0),
      healed: from('healed'),
      stopped: from('escalated', 'killed'),
      review: from('review'),
      /** True while showing store-wide numbers rather than the loaded page. */
      lifetime: !!totals,
    };
  }, [runs, totals]);

  return {
    health,
    scenarios,
    scenariosStatus,
    tools,
    runs,
    audit,
    feed,
    loading,
    reachable,
    connected,
    starting,
    error,
    currentRun,
    selectedId,
    selectRun,
    start,
    review,
    stats,
  };
}

export type Harness = ReturnType<typeof useHarness>;
