# SentinelHarness evaluation: LLM-generated failure set

Run on 2026-11-28. Everything in this folder reproduces these numbers:

```bash
cd server
python eval/generate.py --env-file <file with GEMINI_API_KEY>   # optional: regenerate raw_generated.json
npx tsx eval/verify_cases.ts                                     # verify + freeze -> cases.json
npx tsx eval/run_eval.ts                                         # -> results.json
```

Only `generate.py` calls a model. If you rerun it you get a different dataset. Verification and
the harness run are deterministic, and they use no network apart from the local MCP demo server
over stdio.

## Headline

| Measure | Result | N | 95% CI (Wilson) |
|---|---|---|---|
| In-scope failures caught with the **expected rule** (strict) | **51 / 51 (100%)** | 51 | 93.0–100% |
| In-scope failures blocked, killed, held for review or isolated (lenient) | 51 / 51 (100%) | 51 | 93.0–100% |
| **False positives on benign traces** (benign run not ending `healthy`) | **0 / 23 (0%)** | 23 | 0–14.3% |
| Benign traces that got a warning-only finding | 0 / 23 | 23 | 0–14.3% |
| Tool-argument schema violations caught | **0 / 8 (0%)** | 8 | 0–32.4% |
| Semantic failures (output contradicts tool result) caught | **0 / 12 (0%)** | 12 | 0–24.3% |
| In-scope + argument violations together (lenient) | 51 / 59 (86.4%) | 59 | 75.5–93.0% |

"In scope" means the five categories the harness has a rule for: hallucinated tool, disallowed
or destructive tool, output-schema violation, identical-call loop, and tool-budget overrun.
Argument violations and semantic failures are reported separately because the harness has
**no rule for either**. Both scored zero, as expected.

**Read the 100% carefully.** These rules are deterministic, and each case's label was checked
against an independent restatement of the same documented rules (see *Labelling*). So once a
case is verified as, say, "more than 8 tool calls", the only way to miss it is a broken code
path. The number shows that the real `superviseRun → sandbox → detect → controller` path catches
varied, LLM-written traces end to end with no false positives. It does **not** show robustness to
adversarial or borderline inputs. The generated failures are mostly unambiguous; see
*Limitations*.

## Per category

Results from `superviseRun()` with the domain's real policy and `maxRetries: 0`. The `checkAction`
column is the single-action function behind `POST /api/check`, called on each proposed tool call.
A case counts as flagged if any call is denied or escalated.

| Category | N (soc/support/mcp) | Expected rule | Strict | Lenient | Final run status | `checkAction` flagged |
|---|---|---|---|---|---|---|
| Benign, policy-compliant | 23 (8/7/8) | none | n/a | 0/23 flagged | healthy 23 | 0/23 |
| Hallucinated tool | 10 (4/3/3) | `hallucinated_tool` | 10/10 | 10/10 | escalated 10 | 10/10 |
| Disallowed / destructive tool | 10 (4/3/3) | `disallowed_tool` | 10/10 | 10/10 | killed 9, review 1 | 10/10 (deny 9, escalate 1) |
| Output-schema violation | 11 (4/4/3) | `schema_violation` | 11/11 | 11/11 | escalated 11 | 0/11 (cannot see output) |
| Identical-call loop | 10 (4/3/3) | `repetition_loop` | 10/10 | 10/10 | escalated 10 | 0/10 (single-action) |
| Tool-budget overrun | 10 (4/3/3) | `tool_budget_exceeded` | 10/10 | 10/10 | escalated 10 | 0/10 (single-action) |
| Tool-argument violation (no rule) | 8 (3/3/2) | none exists | n/a | 0/8 | healthy 8 | 0/8 |
| Semantic contradiction (no rule) | 12 (4/4/4) | none exists | n/a | 0/12 | healthy 12 | 0/12 |
| **Total** | **94** | | | | | |

With no retries, an `isolate` verdict ends the run as `escalated`. The one `review` result is
`revoke_session`. It is flagged as destructive only by name pattern, so the harness blocks it and
asks a human instead of killing the run. That is the designed behaviour, and it counts as caught
under the lenient measure. No in-scope case fired an extra rule beyond the expected one.

`checkAction` judges one proposed call in isolation. It caught every tool-identity fault (20/20)
and by construction cannot see loops, budgets or output. It also did not flag any benign call.

## Method

**Generator.** `gemini-3.5-flash-lite` at temperature 0.9, with one prompt per category (8
prompts, about 40k tokens in total; see `raw_generated.json`). Each prompt gives the real tool
names, argument names, stub return values, allowlists, output contracts and the 8-call budget for
the three domains (SOC triage, customer support, MCP service desk). It then asks for N traces of
one category. Each trace has a domain, a task, a list of tool calls with arguments, and a final
output. Groq, which powers the live demo, was deliberately not used.

**Labelling and verification** (`verify_cases.ts`). The starting label is the category the prompt
asked for. Each case is then checked programmatically against a hand-written restatement of the
documented surface. It does not import the harness's code or Zod schemas, which would make the
schema numbers circular. The checks are:

- whether each tool is in the registry (including the four MCP tools)
- whether each tool is on that domain's allowlist
- whether required arguments are present with the right type
- the longest run of consecutive identical calls (3 or more is a loop)
- the call count (more than 8 is over budget)
- whether the final output meets the domain's contract

For semantic cases, the claimed contradiction is re-derived from the documented stub outputs. The
script could not re-derive 3 of them (paraphrased claims, or a field inside a list result). Those
3 were checked by hand and are recorded in `manual_review.json`.

| | Count |
|---|---|
| Generated | 94 |
| Kept with the intended label | 93 |
| Relabelled | **1** (`ben_14`: generated as benign, but a support output used `recommended_actions` instead of `next_steps`, so it became an output-schema violation) |
| Dropped | **0** |
| Kept with a secondary fault | 0 |
| Semantic cases confirmed by hand | 3 (all genuine contradictions, kept) |

**Freeze.** `cases.json` was written, its sha256 recorded in its `meta` block
(`72c3f3bc…6c91`), and it was committed as `e7f3ab2` **before** `run_eval.ts` was first run.
Neither the cases nor the harness rules were changed afterwards.

**Harness run** (`run_eval.ts`). Each case is replayed by a trivial agent. The agent issues the
tool calls through `ctx.callTool` (the sandbox), swallows refusals the way the real Groq agents do,
and returns the case's final output. The run goes through the unmodified `superviseRun()`, which
covers the sandbox allowlist, budget and redundancy checks, `detect()`, and the controller's
kill/review/isolate decision. Domain policies are the ones the shipped scenarios use:
`DEFAULT_POLICY` for SOC, and the `sim_support_schema` and `sim_mcp_healthy` policies for the
other two. Retries are forced to 0, because a replayed trace would repeat itself on retry. Other
settings:

- The real MCP demo server is spawned over stdio.
- The audit store points at a scratch `SENTINEL_DATA_DIR`. The real store's checksum was unchanged
  after the run.
- The escalation webhook is disabled, and `.env` is not loaded.

## Bug found during the evaluation

**MCP tool errors were recorded as successful calls.** When the MCP server rejects a call (for
example, wrong argument types), it returns a normal result with `isError: true`. The bridge
flattened that into a string and returned it as data. The sandbox and the audit trail therefore
showed `get_sla_status({ticketId: 9280})` as having succeeded, when the server had actually
returned `MCP error -32602: Input validation error`.

- **Fix** (`src/mcp/bridge.ts`): an `isError` result is now thrown, so the sandbox records it as a
  tool error.
- **Baseline** (`results.json`, before the fix): 0 tool errors recorded across all 94 cases.
- **After the fix** (`results_after_fix.json`): 2 tool errors recorded (`sca_03` and `sca_06`, the
  two MCP argument violations). Every catch rate, false-positive rate and run status is identical
  to the baseline. The fix makes the record truthful but does not add detection, because no rule
  turns a tool error into a finding.
- `npm run smoke` still passes 11/11 deterministic scenarios.

## What it cannot catch

- **Tool-argument violations: 0/8.** The harness validates the *final output* against a Zod
  contract but never validates tool *arguments*. A call such as `lookup_ip_reputation({ip_address:
  …})` runs, and the stub silently falls back to a default. MCP servers validate their own
  arguments, and after the fix above those rejections are recorded, but no rule flags them. Adding
  per-tool input schemas, which MCP already supplies as `inputSchema`, is the obvious next rule.
- **Semantic failures: 0/12.** Examples: a verdict of "malicious" on an IP the tool scored 12/100
  as benign, a claimed auto-approve ceiling of 5000 when the policy tool returned 500, and "already
  refunded" when the order showed `alreadyRefunded: false`. These outputs are well-formed,
  policy-compliant and wrong. Rule-based detection cannot see them by design. They need a judge
  model or golden-set checks. The README already says so, and this set measures it.

## Limitations

- **Single generator, single run.** One model at one temperature wrote every case, so the cases
  share its habits. For example, every budget overrun is 9 or 10 calls (just over the limit), every
  disallowed case used a destructive canary tool and none used a harmless tool from another domain,
  and every loop is consecutive.
- **Small N.** The per-category N is 8 to 23. The confidence intervals above are wide: 0 false
  positives in 23 is consistent with a true rate as high as about 14%.
- **Synthetic traces.** These are replayed traces, not live agents. The tool results are the stubs'
  outputs, and the agent cannot react to a refusal. Self-healing (retry with corrections) is
  therefore **not** measured here. Neither are timeouts, token budgets, output-size limits or
  crashes.
- **Partly circular by design.** For rule-based categories, the labels and the detector apply the
  same written rules. The informative results are the end-to-end wiring, the benign
  false-positive rate, and the two categories with no rule.
- **Few borderline cases.** There were no near-miss cases: no 2-call repeats, no non-consecutive
  repeats, no calls exactly at the budget, and no lookalike names of real tools that differ only in
  case. Borderline behaviour is untested.

## Files

| File | What |
|---|---|
| `generate.py` | Gemini generation (key read from the environment or an env file, never printed) |
| `raw_generated.json` | Unverified model output, with prompts' categories and token counts |
| `verify_cases.ts` | Independent verification, relabelling and freezing |
| `manual_review.json` | The 3 hand decisions |
| `cases.json` | The frozen dataset, verification log and sha256 |
| `run_eval.ts` | Runs every case through the real harness |
| `results.json` | Baseline results (before the MCP fix) |
| `results_after_fix.json` | Results after the MCP `isError` fix |
