import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from './api';
import type { HarnessEvent, Health, Intervention, Run, Scenario } from './types';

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
  const [runs, setRuns] = useState<Run[]>([]);
  const [audit, setAudit] = useState<Intervention[]>([]);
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
    api.scenarios().then(setScenarios).catch(() => setScenarios([]));
    api.runs().then(setRuns).catch(() => setRuns([]));
    api.audit().then(setAudit).catch(() => setAudit([]));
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
    const es = new EventSource('/api/stream');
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
    async (id: string, decision: 'confirm' | 'override', note?: string) => {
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

  const stats = useMemo(
    () => ({
      runs: runs.length,
      interventions: runs.reduce((n, r) => n + r.interventions.length, 0),
      healed: runs.filter((r) => r.status === 'healed').length,
      stopped: runs.filter((r) => r.status === 'escalated' || r.status === 'killed')
        .length,
      review: runs.filter((r) => r.status === 'review').length,
    }),
    [runs],
  );

  return {
    health,
    scenarios,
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
