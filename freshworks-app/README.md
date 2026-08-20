# SentinelHarness — Freshworks AI Action

Exposes one action to Freshworks AI Agent Studio:

**Check agent action with Sentinel** — given a tool an agent intends to invoke,
returns `allow`, `deny` or `escalate` before anything executes.

## Why this shape

SentinelHarness normally *hosts* the agent: it hands the agent a `callTool`
function and intercepts every call at the boundary. Freddy AI Agent runs its own
loop inside Freshworks, so Sentinel cannot sit in that path. It can answer a
question instead — which is what this app asks.

The three answers are the ones a human reviewer already gets:

| Decision | Meaning |
|---|---|
| `allow` | Registered, non-destructive, on the active allowlist. |
| `deny` | A **fact** objected — the tool is unknown, or declared destructive. |
| `escalate` | An **inference** objected — it only *looks* destructive. The harness will not terminate on a guess. |

`escalate` is why this is not a boolean. An integration offered only allow and
deny forces every guess to become a verdict.

## Files

| File | Purpose |
|---|---|
| `actions.json` | Action contract shown to AI Agent Studio |
| `server/server.js` | Calls Sentinel's `POST /api/check` |
| `config/requests.json` | Request template — host comes from an iparam |
| `config/iparams.json` | `sentinel_host`, `sentinel_api_key` |
| `manifest.json` | Platform 3.0, Node 24.11.0, FDK 10.0.0 |

## Two constraints worth knowing

**Arguments are a JSON string, not an object.** AI Action request parameters must
stay flat — no nested objects — so `toolArgumentsJson` is serialised and parsed
in `server.js`. Malformed JSON is recorded as evidence rather than failing the
safety check.

**It fails closed.** If Sentinel is unreachable, the action returns an error, not
`allow`. A safety check that cannot run has not passed.

## Before it works

1. **Sentinel needs a public URL.** Freshworks calls from its own servers, so
   `localhost:8787` is unreachable. Use a tunnel (`npx ngrok http 8787`) or deploy.
2. Set `sentinel_host` in app settings to that hostname — no scheme, no path.
3. Optionally set `SENTINEL_API_KEY` on the runtime and the matching
   `sentinel_api_key` here; the runtime then rejects calls without it.

## Validating

Requires Node 24.x and FDK 10.x — run `/fw-setup` if the toolchain is missing.

```bash
cd freshworks-app
fdk validate
fdk run          # then exercise server/test_data/checkAgentAction.json
```

## Publishing

`/fw-review` then `/fw-publish` upload it and leave it **In Development**.
Promoting to Live is a manual step in the Developer Portal.
