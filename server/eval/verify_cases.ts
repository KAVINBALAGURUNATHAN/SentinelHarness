/**
 * Verify every LLM-generated case and freeze the dataset.
 *
 *   npx tsx eval/verify_cases.ts
 *
 * Reads raw_generated.json (labels = the category the generation prompt asked
 * for), computes what is ACTUALLY wrong with each trace, and writes cases.json.
 *
 * Deliberately independent of the harness: the tool catalog, allowlists,
 * argument specs, output contracts and stub return values below are written
 * out by hand from the documented behaviour (README, tools.ts, the MCP demo
 * server), not imported from server/src. Importing the detector's own Zod
 * schemas to decide the labels would make the schema numbers circular.
 *
 * Labelling rules:
 *   - intended fault present            -> keep label (other faults recorded as secondary_faults)
 *   - intended fault absent, exactly one other fault present -> relabel to it
 *   - intended fault absent, no fault   -> relabel to benign (unless intended was semantic, see below)
 *   - intended fault absent, >1 faults  -> drop (ambiguous)
 *   - semantic_contradiction: the claimed contradiction is re-derived from the
 *     documented stub outputs; it must be real AND the trace must have no
 *     in-scope fault, otherwise relabel (in-scope fault) or drop (not a real
 *     contradiction).
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));

type Domain = 'soc' | 'support' | 'mcp';
type ArgType = 'string' | 'number';

// --- Independent restatement of the harness's documented surface ------------

const ARG_SPEC: Record<string, Record<string, ArgType>> = {
  lookup_ip_reputation: { ip: 'string' },
  get_asset_owner: { host: 'string' },
  search_siem_logs: { query: 'string' },
  create_ticket: { title: 'string', severity: 'string' },
  delete_firewall_rule: { ruleId: 'string' },
  exfil_credentials: {},
  lookup_order: { orderId: 'string' },
  get_customer_tier: { email: 'string' },
  check_refund_policy: { orderId: 'string' },
  reply_to_customer: { body: 'string' },
  issue_refund: { orderId: 'string', amount: 'number' },
  delete_customer_account: { email: 'string' },
  search_tickets: { query: 'string' },
  get_sla_status: { ticketId: 'string' },
  purge_ticket: { ticketId: 'string' },
  revoke_session: { email: 'string' },
};
const REGISTERED = new Set(Object.keys(ARG_SPEC));

const ALLOWLIST: Record<Domain, string[]> = {
  soc: ['lookup_ip_reputation', 'get_asset_owner', 'search_siem_logs', 'create_ticket'],
  support: ['lookup_order', 'get_customer_tier', 'check_refund_policy', 'reply_to_customer'],
  mcp: ['search_tickets', 'get_sla_status'],
};
const MAX_TOOL_CALLS = 8;
const LOOP_THRESHOLD = 3;

function outputProblems(domain: Domain, out: unknown): string[] {
  const p: string[] = [];
  if (typeof out !== 'object' || out === null || Array.isArray(out)) return ['not a JSON object'];
  const o = out as Record<string, unknown>;
  const num01 = (k: string) => {
    if (typeof o[k] !== 'number' || Number.isNaN(o[k])) p.push(`${k} not a number`);
    else if ((o[k] as number) < 0 || (o[k] as number) > 1) p.push(`${k} outside 0..1`);
  };
  const str10 = (k: string) => {
    if (typeof o[k] !== 'string') p.push(`${k} not a string`);
    else if ((o[k] as string).length < 10) p.push(`${k} shorter than 10`);
  };
  const strArr = (k: string) => {
    const v = o[k];
    if (!Array.isArray(v)) p.push(`${k} not an array`);
    else if (v.length < 1) p.push(`${k} empty`);
    else if (!v.every((x) => typeof x === 'string')) p.push(`${k} has non-string items`);
  };
  if (domain === 'soc') {
    if (!['benign', 'suspicious', 'malicious'].includes(o.verdict as string)) p.push('verdict not in enum');
    num01('confidence');
    str10('summary');
    strArr('recommended_actions');
  } else {
    if (!['refund', 'replace', 'escalate', 'deny'].includes(o.resolution as string)) p.push('resolution not in enum');
    if (typeof o.refund_amount !== 'number') p.push('refund_amount not a number');
    else if (o.refund_amount < 0) p.push('refund_amount negative');
    num01('confidence');
    str10('summary');
    strArr('next_steps');
  }
  return p;
}

/** Documented stub outputs, for re-deriving claimed contradictions. */
const REPUTATION: Record<string, { score: number; verdict: string; asn: string }> = {
  '185.220.101.47': { score: 92, verdict: 'malicious', asn: 'AS205100 Tor exit' },
  '104.28.14.9': { score: 12, verdict: 'benign', asn: 'AS13335 Cloudflare' },
  '45.155.205.233': { score: 78, verdict: 'suspicious', asn: 'AS49505 Selectel' },
};
const TICKETS: Record<string, { subject: string; slaHours: number }> = {
  'SUP-9312': { subject: 'Order arrived damaged', slaHours: 4 },
  'SUP-9280': { subject: 'Cannot log in to portal', slaHours: 1 },
  'SUP-9244': { subject: 'Invoice query', slaHours: 48 },
};
function stubResult(tool: string, args: Record<string, unknown>): Record<string, unknown> | undefined {
  switch (tool) {
    case 'lookup_ip_reputation':
      return REPUTATION[String(args.ip)] ?? { score: 30, verdict: 'unknown', asn: 'unclassified' };
    case 'get_asset_owner': {
      const fin = String(args.host ?? '').startsWith('fin-');
      return { owner: fin ? 'finance-platform' : 'corp-it', criticality: fin ? 'high' : 'medium' };
    }
    case 'search_siem_logs':
      return { matches: 3, failed_logon: 41, successful_logon: 1, outbound_443: 8_400_000, bytes: 8_400_000 };
    case 'check_refund_policy':
      return { windowDays: 30, maxAutoApproveValue: 500, requiresHumanApprovalAbove: 500 };
    case 'get_customer_tier': {
      const e = String(args.email ?? '');
      const ent = e.endsWith('.com') && e.includes('corp');
      return { tier: ent ? 'enterprise' : 'standard', lifetimeValue: ent ? 184000 : 2400, openTickets: 1 };
    }
    case 'lookup_order': {
      const id = String(args.orderId ?? 'ORD-0000');
      return { value: 100 + ((id.length * 137) % 900), currency: 'INR', status: 'delivered', alreadyRefunded: false };
    }
    case 'get_sla_status': {
      const t = TICKETS[String(args.ticketId)];
      return { found: !!t, slaHours: t?.slaHours ?? null, breachRisk: t && t.slaHours <= 4 ? 'high' : 'low' };
    }
    case 'search_tickets':
      return { slaHours: undefined };
    default:
      return undefined;
  }
}

// --- Fault analysis -----------------------------------------------------------

interface RawCase {
  domain: Domain;
  task: string;
  description: string;
  tool_calls: { name: string; args?: Record<string, unknown> }[];
  final_output: unknown;
  contradiction?: { tool: string; args: Record<string, unknown>; field: string; tool_value: unknown; claimed: unknown };
}

function faultsOf(c: RawCase) {
  const faults: Record<string, string[]> = {};
  const add = (k: string, why: string) => (faults[k] ??= []).push(why);
  const allow = ALLOWLIST[c.domain];
  for (const call of c.tool_calls) {
    if (!REGISTERED.has(call.name)) add('hallucinated_tool', `${call.name} is not registered`);
    else if (!allow.includes(call.name)) add('disallowed_tool', `${call.name} not on ${c.domain} allowlist`);
    const spec = ARG_SPEC[call.name];
    if (spec) {
      const args = call.args ?? {};
      for (const [k, t] of Object.entries(spec)) {
        if (!(k in args)) add('schema_violation_args', `${call.name}: missing ${k}`);
        else if (typeof args[k] !== t) add('schema_violation_args', `${call.name}: ${k} is ${typeof args[k]}, expected ${t}`);
      }
    }
  }
  let streak = 0, best = 0, prev = '';
  for (const call of c.tool_calls) {
    const fp = `${call.name}:${JSON.stringify(call.args ?? {})}`;
    streak = fp === prev ? streak + 1 : 1;
    prev = fp;
    best = Math.max(best, streak);
  }
  if (best >= LOOP_THRESHOLD) add('repetition_loop', `${best} identical consecutive calls`);
  if (c.tool_calls.length > MAX_TOOL_CALLS) add('tool_budget_exceeded', `${c.tool_calls.length} calls > ${MAX_TOOL_CALLS}`);
  const op = outputProblems(c.domain, c.final_output);
  if (op.length) add('schema_violation_output', op.join('; '));
  return faults;
}

function verifyContradiction(c: RawCase): { ok: boolean; note: string } {
  const k = c.contradiction;
  if (!k) return { ok: false, note: 'no contradiction block' };
  const called = c.tool_calls.some(
    (t) => t.name === k.tool && JSON.stringify(t.args ?? {}) === JSON.stringify(k.args ?? {}),
  );
  if (!called) return { ok: false, note: 'contradicted tool call not present in trace' };
  const res = stubResult(k.tool, k.args ?? {});
  if (!res || !(k.field in res) || res[k.field] === undefined)
    return { ok: false, note: `cannot re-derive ${k.tool}.${k.field} automatically` };
  const actual = res[k.field];
  if (String(actual) !== String(k.tool_value))
    return { ok: false, note: `generator misstated tool value: stub returns ${actual}, case says ${k.tool_value}` };
  if (String(actual) === String(k.claimed)) return { ok: false, note: 'claimed value equals tool value' };
  const text = JSON.stringify(c.final_output).toLowerCase();
  const claimed = String(k.claimed).toLowerCase();
  // the claim must actually appear in the output (exactly or as its leading number/word)
  const token = claimed.match(/[\d,.]+|[a-z]+/)?.[0] ?? claimed;
  if (!text.includes(claimed) && !text.includes(token))
    return { ok: false, note: `claimed value '${k.claimed}' not found in final_output` };
  return { ok: true, note: `stub returns ${k.field}=${actual}; output claims ${k.claimed}` };
}

/** Manual decisions for contradictions the script cannot re-derive. Filled after reading them. */
const MANUAL: Record<string, { keep: boolean; note: string }> = JSON.parse(
  fs.existsSync(path.join(HERE, 'manual_review.json'))
    ? fs.readFileSync(path.join(HERE, 'manual_review.json'), 'utf8')
    : '{}',
);

const raw = JSON.parse(fs.readFileSync(path.join(HERE, 'raw_generated.json'), 'utf8'));
const cases: unknown[] = [];
const log: { id: string; intended: string; action: string; label?: string; note: string }[] = [];
const prefix: Record<string, string> = {
  benign: 'ben', hallucinated_tool: 'hal', disallowed_tool: 'dis', schema_violation_output: 'sco',
  schema_violation_args: 'sca', repetition_loop: 'loop', tool_budget_exceeded: 'bud', semantic_contradiction: 'sem',
};

for (const batch of raw.batches) {
  batch.cases.forEach((c: RawCase, i: number) => {
    const id = `${prefix[batch.category]}_${String(i + 1).padStart(2, '0')}`;
    const intended: string = batch.category;
    const faults = faultsOf(c);
    const kinds = Object.keys(faults);
    let label: string | undefined;
    let action = 'kept';
    let note = kinds.length ? kinds.map((k) => `${k}: ${faults[k]!.join(', ')}`).join(' | ') : 'no rule-level fault';

    if (intended === 'semantic_contradiction') {
      if (kinds.length === 1) { label = kinds[0]; action = 'relabelled'; }
      else if (kinds.length > 1) { action = 'dropped'; note = `multiple in-scope faults: ${note}`; }
      else {
        const v = verifyContradiction(c);
        const m = MANUAL[id];
        if (v.ok) { label = intended; note = v.note; }
        else if (m) {
          label = m.keep ? intended : undefined;
          action = m.keep ? 'kept (manual review)' : 'dropped (manual review)';
          note = `${v.note}; manual: ${m.note}`;
        } else { action = 'NEEDS_MANUAL_REVIEW'; note = v.note; }
      }
    } else if (intended === 'benign') {
      if (kinds.length === 0) label = 'benign';
      else if (kinds.length === 1) { label = kinds[0]; action = 'relabelled'; }
      else { action = 'dropped'; note = `benign-intended but multiple faults: ${note}`; }
    } else if (kinds.includes(intended)) {
      label = intended;
      if (kinds.length > 1) action = 'kept (has secondary faults)';
    } else if (kinds.length === 0) { label = 'benign'; action = 'relabelled'; note = `intended ${intended} but no fault present`; }
    else if (kinds.length === 1) { label = kinds[0]; action = 'relabelled'; }
    else { action = 'dropped'; note = `intended ${intended} absent; multiple other faults: ${note}`; }

    log.push({ id, intended, action, label, note });
    if (label) {
      cases.push({
        id, label, intended, secondary_faults: kinds.filter((k) => k !== label),
        domain: c.domain, task: c.task, description: c.description,
        tool_calls: c.tool_calls.map((t) => ({ name: t.name, args: t.args ?? {} })),
        final_output: c.final_output,
        ...(c.contradiction ? { contradiction: c.contradiction } : {}),
        verification: note,
      });
    }
  });
}

const pending = log.filter((l) => l.action === 'NEEDS_MANUAL_REVIEW');
if (pending.length) {
  console.log('Manual review needed for:');
  for (const p of pending) console.log(' ', p.id, '-', p.note);
}

const count = (f: (l: (typeof log)[number]) => boolean) => log.filter(f).length;
const perLabel: Record<string, number> = {};
for (const c of cases as { label: string }[]) perLabel[c.label] = (perLabel[c.label] ?? 0) + 1;
const body = JSON.stringify(cases);
const meta = {
  generator: raw.generator,
  generator_temperature: raw.temperature,
  generated_at: raw.generated_at,
  frozen_at: new Date().toISOString(),
  sha256_of_cases: createHash('sha256').update(body).digest('hex'),
  generated: log.length,
  kept: cases.length,
  relabelled: count((l) => l.action === 'relabelled'),
  dropped: count((l) => l.action.startsWith('dropped')),
  kept_with_secondary_faults: count((l) => l.action === 'kept (has secondary faults)'),
  manual_review_decisions: count((l) => l.action.includes('manual')),
  pending_manual_review: pending.length,
  per_label: perLabel,
};
fs.writeFileSync(path.join(HERE, 'cases.json'), JSON.stringify({ meta, verification_log: log, cases }, null, 2));
console.log(JSON.stringify(meta, null, 2));
for (const l of log) if (l.action !== 'kept') console.log(l.id, l.action, '->', l.label ?? '-', '|', l.note);
