import type {
  Health,
  Intervention,
  PolicyValues,
  PolicyView,
  Run,
  Scenario,
  Stats,
} from './types';

async function json<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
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
  run: (id: string) => json<Run>(`/api/runs/${id}`),
  audit: (runId?: string) =>
    json<Intervention[]>(`/api/audit${runId ? `?runId=${runId}` : ''}`),
  policy: () => json<PolicyView>('/api/policy'),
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
  review: (id: string, decision: 'confirm' | 'override', note?: string) =>
    json<Run>(`/api/runs/${id}/review`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ decision, reviewer: 'operator', note }),
    }),
  start: (scenario: string) =>
    json<{ runId: string }>('/api/runs', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ scenario }),
    }),
};
