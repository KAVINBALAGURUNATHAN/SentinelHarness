import { z } from 'zod';
import { TOOLS } from './tools.js';
import { DEFAULT_POLICY, type HarnessPolicy } from '../types.js';

/**
 * The live runtime policy.
 *
 * Policy used to be a constant, which made the Policy page a read-only
 * placard. It is now editable at runtime so the boundary can be demonstrated
 * rather than described: tighten the allowlist, re-run the same scenario, and
 * watch a call that was permitted a moment ago get refused.
 *
 * Two deliberate limits:
 *  - A run captures policy when it starts, so editing never mutates a run
 *    that is already in flight, and the audit trail stays truthful.
 *  - Scenarios may override any field. Editing a default therefore affects
 *    only the scenarios that don't set that field themselves — `overriddenBy`
 *    below reports exactly which those are, so the UI can say so plainly.
 */

// Copies the nested judge object too, so a patch never mutates DEFAULT_POLICY.
const fresh = (): HarnessPolicy => ({
  ...DEFAULT_POLICY,
  judge: { enabled: !!DEFAULT_POLICY.judge?.enabled },
  sideEffectOverrides: { ...(DEFAULT_POLICY.sideEffectOverrides ?? {}) },
});

let current: HarnessPolicy = fresh();

/** Bounds keep a mistyped value from wedging the runtime mid-demo. */
export const PolicyPatchSchema = z
  .object({
    timeoutMs: z.number().int().min(500).max(120_000),
    maxRetries: z.number().int().min(0).max(5),
    maxToolCalls: z.number().int().min(1).max(50),
    loopThreshold: z.number().int().min(2).max(20),
    maxOutputBytes: z.number().int().min(100).max(1_000_000),
    maxTokens: z.number().int().min(500).max(200_000),
    allowedTools: z
      .array(z.string())
      .max(50)
      // Refuse to allowlist something that doesn't exist: it would silently do
      // nothing, and the operator would think the change took effect.
      .refine((names) => names.every((n) => n in TOOLS), {
        message: 'allowedTools contains a tool that is not registered',
      })
      // The whole point of a canary is that it cannot be permitted from a form.
      .refine((names) => names.every((n) => !TOOLS[n]?.dangerous), {
        message:
          'Destructive tools cannot be added to the allowlist from the console — that is the boundary this product exists to hold.',
      }),
    outputSchema: z.enum(['soc-triage', 'support-resolution', 'none']),
    // Only the switch is editable. The model is server configuration
    // (JUDGE_MODEL) and is reported read-only by GET /api/policy.
    judge: z.object({ enabled: z.boolean() }).strict(),
    // Configurable, default on. Turning it off lets irreversible tools run
    // without a human; it never re-enables retrying after one has run.
    irreversibleRequiresHuman: z.boolean(),
    retryAfterSideEffect: z.boolean(),
    sideEffectOverrides: z
      .record(z.enum(['read_only', 'reversible', 'irreversible']))
      .refine((o) => Object.keys(o).length <= 50, { message: 'too many side-effect overrides' })
      .refine((o) => Object.keys(o).every((n) => n in TOOLS), {
        message: 'sideEffectOverrides names a tool that is not registered',
      })
      // An override may tighten or correct a guess. It may not talk the
      // runtime out of a declaration that a tool cannot be undone.
      .refine(
        (o) =>
          Object.entries(o).every(
            ([n, v]) =>
              v === 'irreversible' ||
              !(TOOLS[n]?.sideEffect === 'irreversible' && TOOLS[n]?.sideEffectSource === 'declared'),
          ),
        { message: 'A tool declared irreversible by its author cannot be downgraded by a policy override.' },
      ),
  })
  .partial();

export type PolicyPatch = z.infer<typeof PolicyPatchSchema>;

export function getRuntimePolicy(): HarnessPolicy {
  return {
    ...current,
    judge: current.judge ? { ...current.judge } : undefined,
    sideEffectOverrides: { ...(current.sideEffectOverrides ?? {}) },
  };
}

export function patchRuntimePolicy(patch: PolicyPatch): HarnessPolicy {
  current = { ...current, ...patch };
  return getRuntimePolicy();
}

export function resetRuntimePolicy(): HarnessPolicy {
  current = fresh();
  return getRuntimePolicy();
}

/** Has the operator moved away from the shipped defaults? */
export function isModified(): boolean {
  return JSON.stringify(current) !== JSON.stringify(DEFAULT_POLICY);
}

/**
 * Which scenarios pin a given policy field, and so ignore the runtime default.
 * Surfacing this stops the console lying about the reach of an edit.
 */
export function overriddenBy(
  scenarios: { id: string; policy?: Partial<HarnessPolicy> }[],
): Record<string, string[]> {
  const map: Record<string, string[]> = {};
  for (const s of scenarios) {
    for (const key of Object.keys(s.policy ?? {})) {
      (map[key] ??= []).push(s.id);
    }
  }
  return map;
}

export { DEFAULT_POLICY };
