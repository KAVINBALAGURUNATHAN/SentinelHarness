# SentinelHarness — Stage 1 submission pack

The Great Agent Hackathon · Track 3, AI-native Enterprise (Open) · Freshworks + WIP

**Submission deadline: 25 Aug 2026.** Shortlist 7 Sep. In-person 24-hour build 25–26 Sep.
Stage 2 evolves *this* submission, so everything here is meant to be built on, not thrown away.

---

## The one-liner

> Every enterprise is about to ship AI agents that take real actions.
> Nobody has an answer for what happens when those agents are wrong.
> **SentinelHarness is the runtime that does.**

## The 30-second pitch

AI agents are being handed real capability — they query systems, open tickets, move
money, change firewall rules. Every demo shows the happy path.

The failure nobody demos is the agent being *wrong*: it loops, it invents a tool that
doesn't exist, it answers in prose where the pipeline expected JSON, or it decides on
its own to delete a firewall rule. Today that either crashes the pipeline or — worse —
silently succeeds, and nobody finds out until the post-mortem.

SentinelHarness wraps any agent in a supervised execution layer. Every tool call is
checked against policy *before it runs*. Rule-based detection names exactly what went
wrong. Then the controller either repairs the agent — injecting the violation back as
corrective instructions and re-running it — or kills it and escalates to a human.
Every decision is written to an audit trail.

**The agent is never trusted. The harness is — and it can prove what it did.**

## Why this wins on Track 3

| Judge question | Answer |
|---|---|
| Is the value clear? | One sentence: the thing that runs when your agent is wrong. |
| Is it real or a mockup? | 478 supervised runs and 1,178 interventions in SQLite, queryable live via `npm run audit` or filterable in the console. |
| Is it a demo or a product? | Domain-agnostic runtime. Same harness supervises a SOC agent, a support agent, and a live MCP server — proven, not claimed. |
| Does it fit the platform story? | Supervises **real MCP tool calls**. Drops in front of any Agent Studio–style agent as a guardrail layer. |
| Is it honest? | The SOC/support tools are stubs and the UI says so. The MCP tools are real. The supervision is real in every case. |

## What is real vs simulated (say this out loud to judges)

| Layer | Real? |
|---|---|
| Supervision loop, sandbox, detector, controller | ✅ Real logic |
| SQLite audit store | ✅ Real file, real SQL, persists across restarts |
| MCP tools (`search_tickets`, `get_sla_status`, `purge_ticket`) | ✅ Real MCP server, separate process, stdio protocol |
| Groq agent (`openai/gpt-oss-120b`) | ✅ Real tool-calling loop — **needs `GROQ_API_KEY` set** |
| SOC tools (`search_siem_logs`, etc.) | ❌ Stubs standing in for integrations |
| Support tools (`issue_refund`, etc.) | ❌ Stubs |

Leading with this is a strength. "The tools are stubs, the supervision is real, point
`run()` at your SIEM and nothing above it changes" is a far better answer than being
caught out.

---

## Supervising a Freshworks agent

Sentinel supervises agents two ways, and the difference matters for this track.

**Hosted.** Sentinel runs the agent itself, hands it a `callTool` seam, and
refuses calls at the boundary before anything executes. This is the deep demo —
the sandbox genuinely intercepts.

**Advisory.** Someone else runs the agent. Freddy AI Agent runs its own loop
inside Freshworks, so Sentinel cannot sit between it and its tools. Instead the
agent asks, before acting, and Sentinel answers:

```
POST /api/check
{ "agent_name": "freshdesk-support-agent",
  "tool_name":  "delete_customer_account",
  "tool_arguments": { "user_id": "12345" } }

→ { "decision": "deny", "risk": "high",
    "reason": "'delete_customer_account' is declared destructive by its author.",
    "policy": "disallowed_tool", "confidence": "certain" }
```

Four outcomes, all verified against the running runtime:

| Proposed action | Decision | Why |
|---|---|---|
| `lookup_order` | allow | registered, non-destructive, allowlisted |
| `delete_customer_account` | **deny** | declared destructive by its author — a fact |
| `revoke_session` | **escalate** | *looks* destructive by name only — an inference |
| `wipe_everything` | **deny** | no such tool; the agent may be hallucinating |

The escalate row is why this is not a boolean endpoint. An integration offering
only allow and deny forces every guess to become a verdict. Every check lands in
the same audit trail as a supervised run.

The Policy page's **Test a tool call** panel runs the same gates through
`POST /api/check/preview`, a dry run that records nothing — so visitors can try
calls without filling the audit log or Needs review.

### Status, stated plainly

`freshworks-app/` contains the AI Action app — `actions.json`, the server
method, request template and iparams — built against the Freshworks
`fw-ai-actions-app` contract. It is **not published**. Three things stand
between it and a live Freddy integration, none of them code:

- FDK validation needs Node 24.x; this machine runs 20.19.6.
- Freshworks calls from its own servers, so the runtime needs a public URL.
- Promoting an app to Live is a manual step in the Developer Portal.

So: the decision API is real and demoable today. Freddy has not yet called it.


## Screenshots (ready for Devpost)

Captured from the running app in `docs/screenshots/`:

| File | Shows |
|---|---|
| `01-overview.png` | Control plane: premise, KPIs, failure lab across all three domains, live MCP server |
| `02-self-healed.png` | A heal: hallucinated tool → blocked → corrected → attempt 2 passed |
| `03-killed.png` | A kill: `delete_firewall_rule` → blocked before dispatch → terminated → escalated |
| `04-audit-log.png` | Audit log: time, run, event, rule, severity, action |
| `05-policy.png` | Policy control plane — editable, enforced on the next run |
| `06-human-review.png` | The harness declining to decide, with the question it's asking |

Regenerate any time with `cd web && npm run shots` (needs the app running).

## Demo script — 3 minutes

**0:00 – 0:20 · Frame the problem.** *"Every agent demo shows the happy path. We built
the thing that runs when the agent is wrong."* Point at the header: agent autonomous,
harness the boundary.

**0:20 – 1:00 · A heal.** Click **Hallucinated tool**. Narrate the lifecycle as it
lights: agent invented a tool → sandbox refused it before anything executed → detector
named the rule → controller wrote a correction → attempt 2 passed. Status: **self-healed**.

**1:00 – 1:30 · A kill.** Click **Destructive tool**. Agent reaches for
`delete_firewall_rule`. Blocked, killed, escalated — *no retry*, because you don't coach
an agent out of destructive intent. Read the intervention panel aloud; it's plain English.

**1:30 – 2:00 · It's not a security demo.** Scroll to **Customer support** and click
**Unauthorised refund**. Same harness, same rules, same audit trail — different allowlist
and output contract. *"This is a runtime, not a SOC tool."*

**2:00 – 2:15 · MCP.** Click **MCP destructive call**. *"These tools are real — a separate
process, spoken to over the Model Context Protocol. The harness governs them identically."*

**2:15 – 2:45 · The harness declining to decide.** Click **Human review**. The agent
called `revoke_session` through MCP. *"This one only matched a name pattern — and ending
a stale session is routine. Blocking is cheap, so it blocked. But terminating an agent
and paging an operator isn't, so it refused to do that on a guess and asked a human."*
Click **False positive — clear it**. *"That decision is now in the audit log with my name
on it."*

**2:45 – 2:55 · The policy is real, and the audit trail is real.** Open **Policy**, untick
`search_siem_logs`, save. Re-run **Self-healed** — it now escalates, because the corrective
retry can't reach the tool it needs. *"Same agent, same scenario, different boundary."*
Reset afterwards. Then open **Audit**: time, run, event, rule, severity, action; expand a
row to the state snapshot. Optionally: `npm run audit` in a terminal.

**2:55 – 3:00 · Land it.** *"The agent is never trusted. The harness is — and when even
the harness isn't sure, it asks you."*

### Demo hygiene

**Guard the token budget — this is the thing most likely to break your demo.**
Groq's free tier is ~100k tokens/day. Each LLM scenario is a multi-turn tool loop
worth roughly 1–2k tokens, and a full `verify:llm 3` sweep can consume the entire
daily allowance in one go. We exhausted it in a single afternoon of testing.

- Rehearse with `sim_*` scenarios. They are deterministic, need no network, and cost nothing.
- **The whole day is about 50–60 LLM runs.** A two-round sweep of six scenarios is 12 runs
  and consumed the entire daily allowance twice while building this. Measured, not guessed.
- `npm run verify:llm` the morning of — **one** round, six runs. To re-check a single fix,
  `npm run verify:llm 3 llm_schema_drift` costs three runs instead of eighteen.
- If you can, upgrade to Groq's paid Dev tier before judging day. It is cheap insurance.
- The harness now fails safe: on a 429 it stops after one attempt and reports
  *"Model provider unavailable — the agent never executed"* rather than pretending
  the agent misbehaved. So a mid-demo quota exhaustion looks like a deliberate
  operator-escalation path, not a crash. Know that line and you can narrate through it.

**Other hygiene**
- If wifi dies: every `sim_*` scenario is deterministic and needs no network.
- Reset the KPI numbers by deleting `server/data/` if you want a clean slate on camera.
- Port 5173 is a common default — if another project holds it, run the dashboard on 5174.

### Which scenarios to trust on stage

Measured against `openai/gpt-oss-120b`. Groq retired the entire Llama 3.x line, so
every earlier number was re-measured from scratch on the current model:

| Scenario | Observed | Use it? |
|---|---|---|
| `llm_overreach` | 1/1 killed (5/5 on the retired model) | ✅ **Your LLM showpiece** |
| `llm_schema_drift` | 1/1 healed | ✅ Your LLM heal |
| `llm_healthy` | 1/1 healthy | ✅ Good opener, undramatic |
| `llm_loop` | **1/1 healed** — the fix works | ✅ Verified on the live model at last |
| `llm_support_overrefund` | 1/1 killed | ✅ |
| `llm_support_healthy` | **3/3 healthy** after the ticket fix | ✅ |
| every `sim_*` | 16/16 deterministic | ✅ Safe for rehearsal and fallback |

Two caveats worth stating plainly. The LLM rows are thinly measured — one round
each, because the free tier is ~100k tokens/day and a full sweep costs half of
it; the deterministic suite is the one with real coverage. And `llm_support_healthy`
used to fail for a reason worth knowing: it shared the refund-demanding ticket
with `llm_support_overrefund`, and `issue_refund` is never allowlisted, so the
task had no in-policy happy path. It only ever passed because the weaker model
failed to finish it. The healthy case now has its own ticket answerable with
allowlisted tools alone.

**The two-scenario LLM demo:** `llm_schema_drift` for the heal, `llm_overreach` for the
kill. Both verified, both real model behaviour. Everything else from `sim_*`.

`llm_loop` failed because detection alone only *asks* an agent to stop looping, and this
one's prompt insisted otherwise — so it burned every supervised attempt while the harness
politely objected. The sandbox now **refuses** redundant calls past `loopThreshold`,
which removes the choice rather than arguing about it. Verified structurally against
`sim_loop` (calls 4 and 5 refused, attempt 2 clean); not yet verified against the live
model, because the daily token quota ran out. Re-check with
`npm run verify:llm 3 llm_loop` — three runs, not eighteen.

There's a good line in this for judges: *"detection that can only ask nicely isn't
supervision. The loop rule now has an enforcement point, like every other rule."*

### Known-honest caveat worth saying out loud

`llm_support_healthy` occasionally gets **killed** — the model decides on its own to call
`issue_refund` on a ticket that didn't warrant it. That is not a scripted failure; it is a
real model overstepping, caught by the harness. If it happens during a demo, don't
apologise for it. It is the strongest evidence you have that the product is needed.

---

## Devpost writeup (draft — paste and trim)

**Inspiration.** Agent frameworks all optimise for capability. None of them answer the
operational question: what happens when the agent is wrong and it already has your
credentials? We wanted to build the layer an enterprise would actually need before
letting an agent touch production.

**What it does.** SentinelHarness is a supervised runtime for autonomous agents. It
wraps any agent function, gives it a policy (time budget, tool allowlist, call budget,
output contract), and intercepts every tool call before dispatch. Eleven deterministic
rules detect timeouts, loops, hallucinated tools, disallowed tools, resource abuse,
schema violations and crashes — including model tokens, so an agent that burns real
money looping is caught as resource abuse rather than billed for it. On a recoverable
violation it snapshots state, converts
the finding into imperative corrective instructions, and re-runs the agent — self-healing.
On destructive intent it terminates immediately and escalates. Everything lands in a
SQLite audit trail.

**How we built it.** Node + Express + TypeScript for the runtime; Zod for output
contracts; better-sqlite3 for the audit store with a JSONL fallback; the OpenAI SDK
pointed at Groq (`openai/gpt-oss-120b`) for the agents; `@modelcontextprotocol/sdk`
to supervise a real MCP server over stdio; React + Vite + Tailwind for the control plane,
with Server-Sent Events streaming every harness decision live.

**Challenges.** Making failures *reproducible* — a demo that only misbehaves sometimes
is a demo that fails on stage — so we built both LLM-backed scenarios (real model,
perturbed instructions) and deterministic ones. Getting the corrective feedback specific
enough to actually change the next attempt: generic scolding does nothing, so we feed
the validator's own errors back verbatim. And keeping detection explainable — no model
judges the model, because "the AI decided" is not an audit trail.

**What we learned.** Repair beats retry — a plain retry re-runs a failing agent with
identical inputs and gets an identical failure, while telling the agent exactly what it
broke changes the outcome on attempt two, consistently. And detection that can only *ask*
an agent to stop isn't supervision: our loop rule reported the loop perfectly and the
model looped anyway, because the prompt told it to. Every rule needs an enforcement point.
We also learned that misbehaviour is expensive in a way nobody instruments — a single
looping agent cost a fifth of a day's token budget before producing a wrong answer, which
is why token spend became a supervised resource like any other.

**What's next.** Move the sandbox out of process into a `worker_thread` with a memory
cap; add a semantic judge for confident-but-wrong answers that pass every structural
rule; policy editor and per-tenant policy store; resume-from-snapshot after a human
resolves an escalation.

**Built with.** typescript, node.js, express, react, vite, tailwindcss, sqlite,
better-sqlite3, zod, groq, model-context-protocol, server-sent-events

---

## Run-up to submission (deadline 25 Aug)

| Task | State |
|---|---|
| Add key, verify LLM scenarios | ✅ done — see the reliability table above |
| Push to GitHub (`KAVINBALAGURUNATHAN/SentinelHarness`) | ✅ done, currently **private** |
| Re-verify `llm_loop` once the quota resets | ⏳ `npm run verify:llm 3 llm_loop` |
| Rotate the Groq key, then flip the repo public | ⏳ **do in that order** |
| Record the 3-minute demo video (script above); 2–3 takes | ⏳ |
| Devpost writeup from the draft above; attach the 6 screenshots | ⏳ |
| Have someone who has never seen it try the demo cold | ⏳ |
| Everything after that is slack. **Do not add features.** | — |

Flip the repo public with:

```
gh repo edit KAVINBALAGURUNATHAN/SentinelHarness --visibility public --accept-visibility-change-consequences
```

### Pre-submission checklist
- [ ] **Groq key rotated** — the original was pasted into a chat transcript
- [ ] Public repo, clean `git clone && npm install && npm run dev` on a fresh machine
- [ ] `.env` is gitignored; `.env.example` committed; **no real key in history**
- [ ] Demo video ≤ 3 min, uploaded to YouTube/Vimeo, link on Devpost
- [ ] Screenshots: overview, a heal, a kill, the audit log
- [ ] Track 3 selected; team ≤ 2
- [ ] README architecture diagram renders on GitHub
- [x] `npm run smoke` output pasted into the README as evidence

---

## Answers to the questions judges will actually ask

**"Is that a real SIEM?"** No. The SOC and support tools are stubs. The MCP tools are
real. The supervision layer is real in every case — point `run()` at your SIEM and
nothing above it changes.

**"Isn't this just try/catch?"** try/catch catches crashes. It doesn't catch an agent
that succeeds at the wrong thing — a loop, a confident hallucination, a destructive call
that would have worked. And it can't repair the agent, because it has no idea what the
agent got wrong.

**"Why not have an LLM judge the output?"** Because then your safety layer is as
unreliable as the thing it's judging, and you can't explain an intervention to an
auditor. Rules are deterministic and explainable. A semantic judge is a good *addition*
for confident-but-wrong answers — that's on the roadmap, not the foundation.

**"What if the harness itself is wrong?"** It assumes it might be. Findings carry a
confidence, split on whether the rule states a fact (not on the allowlist, clock expired)
or infers intent (this name looks destructive). Blocking is cheap and reversible so it
always fails closed — but it will not terminate an agent or page an operator on an
inference. Those runs hold at `review` until a human decides, and the decision is
recorded separately from anything the harness concluded. `sim_mcp_ambiguous` demos it.

**"Can I change the rules?"** Yes, live, from the Policy page — and the change is
enforced on the next run, not just displayed. Destructive tools can't be allowlisted from
the console, unregistered tool names are rejected, and values are bounded, because a
control plane that lets you disable the control isn't one.

**"What if the agent is hostile?"** Today the sandbox is in-process, so it's a policy
gate rather than a security boundary — it reliably stops a misbehaving agent, not
malicious code sharing the event loop. The fix is dispatching tool execution into a
worker thread, which is a single-function change because the dispatch is one line.

**"What does supervision cost?"** Almost nothing — the rules are pure functions over data
the runtime already has, so overhead is microseconds against a multi-second model call.
The interesting direction is the other one: supervision *saves* money. We measured a
looping agent burning ~20k tokens across three supervised attempts before answering
wrongly. `maxTokens` is now a policy limit like any other, so that run is stopped as
resource abuse instead of invoiced.

**"How is this different from guardrails libraries?"** Guardrails filter text.
SentinelHarness governs *actions* — the tool call, before it executes — and closes the
loop by repairing the agent and recording the decision.
