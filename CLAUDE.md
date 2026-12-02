# SentinelHarness — working guidance

A supervised runtime for autonomous AI agents. See `README.md` for architecture
and `SUBMISSION.md` for the demo script.

---

## UI design constraints

These are binding. They exist because the alternative has already been tried on
this project and read as machine-generated.

### The product this must look like

A mature SaaS security console designed by a professional product designer —
the register of Linear, Vercel, Datadog, Sentry. An operator stares at this
during an incident. It is scanned and operated, not read.

**Establish the visual system before implementing components.** Decide spacing,
type scale, radii and palette first, then build to them. Do not design
screen-by-screen and reconcile later.

### Rules

- **shadcn/ui is the base component system.** Registries are configured in
  `web/components.json`; the `@/*` alias resolves through `vite.config.ts`.
- **Restrained spacing** on an 8px grid, 4px half-steps for inline gaps only.
- **Typography carries hierarchy**, not size alone. Weight and colour before
  scale. Headings stay close to body size.
- **Subtle borders and consistent radii.** Depth comes from surface + 1px
  border, never from shadow stacks.
- **Limited colour.** The palette is a navy-tinted dark (adopted from the alt UI
  in Dec 2026); colour is reserved for
  system state (`ok` / `warn` / `danger` / `info`) and means something every
  time it appears.
- **Strong information density.** Compact tables, tabular numerals in columns,
  no wasted vertical rhythm. A judge should see many rows at once.
- **Mono is for identifiers only** — tool names, rule names, run ids, JSON.

### Do not

Gradients. Glassmorphism. Glowing backgrounds. Floating cards. Oversized
headings. Decorative blobs. Animation without purpose. Repeated rounded cards
as a layout device. Emoji as section markers. Icon-only navigation that has to
be decoded. All-caps event names in saturated pills.

### Budget for the libraries

| Source | Share | Used for |
|---|---|---|
| shadcn/ui | ~80% | Components, layout, forms, dialogs, tables |
| Magic UI | ~10% | Only where an interaction genuinely benefits from motion |
| Aceternity | 5–10% | Specific visual sections, never the design language |
| 21st.dev | 0% | Reference and inspiration only — do not paste output in |

Combining all four with Framer Motion and assorted icons is the fastest route
back to looking AI-generated. Reach for the smallest one that solves the
problem.

### Motion

The lifecycle updating live over SSE is the one motion that earns its place —
it shows supervision happening. Everything else needs an argument. Respect
`prefers-reduced-motion`.

---

## Non-negotiables beyond design

- **Never render a value the backend did not supply.** No placeholder counts,
  no invented metrics. This has bitten the project twice: KPIs once counted a
  50-row page and reported it as a lifetime total of a 478-run store, and the
  audit log said "200 events" against 1,222. If a number names a population,
  it must be that population.
- **Show real identifiers**, then gloss them. `disallowed_tool` and `isolate`
  are what the runtime recorded; `web/src/explain.ts` supplies the plain
  sentence beside them. Do not replace the identifier with prose.
- **Attribute every actor** in the activity trace — agent, sandbox, detector,
  controller, runtime — and mark the agent untrusted. The boundary must be
  legible in the log itself.

## Verifying changes

- `cd server && npm run smoke` — 22 scenarios. The 16 `sim_*` are deterministic
  and offline. smoke loads `.env`, so the 6 `llm_*` run and spend Groq tokens
  whenever a key is present — prefix `GROQ_API_KEY=` to skip them.
- `npm run verify:store` — store contract, SQLite and the JSONL fallback.
- `npm run verify:llm` — costs real tokens; one round of six scenarios is
  ~53k against a ~100k/day free tier. Rehearse on `sim_*`.
- Drive the real UI before claiming a fix works. Bugs here have repeatedly
  lived in paths tests do not touch: the HTTP layer, the JSONL fallback, and
  count labels.

## Ports

Backend `8787`, dashboard `5174`. Port 5173 has twice been occupied by a
different app — confirm the page title before trusting a screenshot.
