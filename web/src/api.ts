import type {
  EvalSummary,
  ReviewDecision,
  CheckPreview,
  Health,
  Intervention,
  PolicyValues,
  PolicyView,
  Run,
  Scenario,
  Stats,
  ToolInfo,
} from './types';

/**
 * Where the harness API lives. Empty in development (Vite proxies /api to
 * :8787); set VITE_API_URL at build time when the dashboard is hosted apart
 * from the server, e.g. https://sentinel-harness-api.onrender.com
 */
export const API_BASE: string = (import.meta.env.VITE_API_URL ?? '').replace(/\/+$/, '');

async function json<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(API_BASE + url, init);
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`${res.status} ${res.statusText}: ${body}`);
  }
  return res.json() as Promise<T>;
}

export const api = {
  health: () => json<Health>('/api/health'),
  scenarios: () => json<Scenario[]>('/api/scenarios'),
  runs: () => json<Run[]>('/api/runs'),
  stats: () => json<Stats>('/api/stats'),
  tools: () => json<ToolInfo[]>('/api/tools'),
  run: (id: string) => json<Run>(`/api/runs/${id}`),
  // The console filters client-side, so it needs the whole window it claims to
  // be searching — loading 200 while the store holds thousands made a filter
  // that found nothing look like a lossy audit trail.
  audit: (runId?: string, limit = 2000) =>
    json<Intervention[]>(
      runId ? `/api/audit?runId=${runId}` : `/api/audit?limit=${limit}`,
    ),
  policy: () => json<PolicyView>('/api/policy'),
  /** Measured evaluation results from server/eval/. */
  evaluation: () => json<EvalSummary>('/api/eval'),
  patchPolicy: (patch: Partial<PolicyValues>) =>
    json<{ policy: PolicyValues; modified: boolean }>('/api/policy', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(patch),
    }),
  resetPolicy: () =>
    json<{ policy: PolicyValues; modified: boolean }>('/api/policy/reset', {
      method: 'POST',
    }),
  /** Resolve a run the harness declined to decide. */
  review: (id: string, decision: ReviewDecision, note?: string) =>
    json<Run>(`/api/runs/${id}/review`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ decision, reviewer: 'operator', note }),
    }),
  /** Dry-run a single proposed tool call. Records nothing. */
  previewCheck: (body: {
    toolName: string;
    toolArguments?: Record<string, unknown>;
    agentName?: string;
    /** Judge against this scenario's effective policy instead of the runtime one. */
    scenario?: string;
  }) =>
    json<CheckPreview>('/api/check/preview', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  start: (scenario: string) =>
    json<{ runId: string }>('/api/runs', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ scenario }),
    }),
};
