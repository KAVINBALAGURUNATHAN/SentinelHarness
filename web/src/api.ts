import type { Health, Intervention, Run, Scenario } from './types';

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
  run: (id: string) => json<Run>(`/api/runs/${id}`),
  audit: (runId?: string) =>
    json<Intervention[]>(`/api/audit${runId ? `?runId=${runId}` : ''}`),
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
