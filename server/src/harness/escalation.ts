import type { Intervention, Run } from '../types.js';

/**
 * Human-escalation stub. Always logs; additionally POSTs to a webhook when
 * ESCALATION_WEBHOOK_URL is set (a Slack incoming webhook works as-is).
 * Failure to notify must never take down a run, so everything is swallowed.
 */
export async function escalateToHuman(run: Run, intervention: Intervention) {
  const line =
    `[ESCALATION] run=${run.id} agent=${run.agentName} scenario=${run.scenario} ` +
    `after ${run.attempts.length} attempt(s): ${intervention.reason}`;
  console.warn(line);

  const url = process.env.ESCALATION_WEBHOOK_URL;
  if (!url) return { delivered: false, channel: 'log-only' as const };

  try {
    await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        text: line,
        runId: run.id,
        task: run.task,
        reason: intervention.reason,
        interventions: run.interventions.map((i) => ({
          type: i.type,
          reason: i.reason,
          ts: new Date(i.ts).toISOString(),
        })),
      }),
      signal: AbortSignal.timeout(4_000),
    });
    return { delivered: true, channel: 'webhook' as const };
  } catch (err) {
    console.warn('[sentinel] escalation webhook failed:', (err as Error).message);
    return { delivered: false, channel: 'webhook-failed' as const };
  }
}
