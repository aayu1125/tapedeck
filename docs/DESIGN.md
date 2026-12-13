# Postflight: design (Day 1)

> A flight recorder for AI agents. Every production failure becomes a regression test that can block a bad release.

Status: draft v1 · Owner: Deepak Kumar Kalwar · Week 1 of the "Trustworthy AI Agents" series

## 1. Problem

Teams that run AI agents can already *see* what their agents do. The harder part is turning what they see into *tests*.
Public survey data shows tracing is common while evaluation lags behind (see "References"). When an agent fails in production, the usual next step is a screenshot in a chat, and the same bug returns two releases later.

## 2. What Postflight does (one paragraph)

Add a three-line SDK to an agent. Postflight records each run as a tree of steps (model calls, tool calls, retrievals), with tokens, cost, time and errors. It groups similar failures. With one click, a failed run becomes a **case**: the input plus the *recorded tool responses*. A command-line tool replays every case against the new version of the agent, with tools served from the recording, so the result is repeatable and costs nothing. If a case that used to pass now fails, the pull request is blocked.

## 3. Honest positioning

Tracing and eval platforms already exist (Langfuse, LangSmith, Braintrust, Phoenix and others). Postflight does **not** claim to be first. Its sharp wedge is:

| Wedge | Why it matters |
|---|---|
| **Deterministic replay** ("cassettes"): tool results come from the recording | Tests are free, fast and repeatable, with no flaky live calls |
| **Zero-setup, local-first**: SQLite by default, one command to run, no account | Anyone can try it in two minutes, offline, with local models |
| **Failure to test in one click**, then a **CI gate** | Closes the loop that surveys say teams struggle with |
| **Small, readable codebase** with written decisions | A learning resource, not a black box |

## 4. Goals and non-goals

Goals (Week 1): SDK, ingestion API, trace viewer, failure grouping, case promotion, replay runner, CLI, GitHub Action, Docker, docs, tests, CI.
Non-goals: multi-tenant billing, user management beyond one admin, hosted cloud, auto-instrumentation for every framework, ML-based clustering.
Stretch: Postgres adapter, Python SDK, OTLP import polish.

## 5. Architecture

```mermaid
flowchart LR
  A[Your agent + @postflight/sdk] -->|batched JSON / OTLP| B[Ingest API - Fastify]
  B --> C[(SQLite WAL; Postgres later)]
  C --> D[Failure detector + fingerprint]
  C --> E[Web UI - React]
  E -->|promote failure| F[Case store]
  F --> G[CLI: postflight run]
  G -->|replay with cassette| A
  G --> H[JUnit + Markdown + exit code]
  H --> I[GitHub Action: PR gate]
```

Monorepo (pnpm workspaces):

```
packages/core     shared types, zod schemas, fingerprint, cost table
packages/sdk      @postflight/sdk: trace(), span(), wrap helpers, redaction, batching
packages/cli      postflight run | init | export
apps/server       Fastify API + SQLite repository + failure detector
apps/web          React + Vite dashboard
examples/demo-agent   offline agent (fake model + fake tools), no API key needed
.github/          CI workflow + composite Action
docs/             design, ADRs, threat model
```

## 6. Data model

- **project**: id, name, api_key_hash, created_at
- **run**: id, project_id, name, started_at, ended_at, status (ok/error), input, output, total_tokens, total_cost_usd, tags, fingerprint?
- **span**: id, run_id, parent_id, kind (llm/tool/retrieval/agent/custom), name, started_at, ended_at, status, input, output, error_type, error_message, model, tokens_in, tokens_out, attrs(JSON)
- **failure**: id, run_id, rule (error, tool_error, loop, budget, empty_output, feedback), fingerprint, detail
- **case**: id, project_id, title, source_run_id, input, cassette(JSON: ordered tool call to result), assertions(JSON), created_at
- **suite_run**: id, started_at, commit_sha, results(JSON), passed, failed

Indexes: span(run_id), run(project_id, started_at DESC), failure(fingerprint).

## 7. SDK (public surface, kept tiny)

```ts
import { postflight } from "@postflight/sdk";
const pf = postflight({ endpoint, apiKey });

await pf.run("support-agent", { input }, async (ctx) => {
  const answer = await ctx.llm("draft", { model }, () => callModel(...));
  const data = await ctx.tool("lookup_order", { id }, () => lookup(id));  // recorded, replayable
  return answer;
});
```

`ctx.tool` is the key: in *record* mode it runs and stores the result; in *replay* mode it returns the stored result and never calls the real tool.
Redaction runs in the SDK before data leaves the process (emails, API keys, bearer tokens, card-like numbers).
Batching: flush every 1 s or 100 spans; never block or crash the host agent (errors are swallowed and counted).

## 8. API

| Method | Path | Purpose |
|---|---|---|
| POST | /v1/traces | Batch of runs and spans (own schema) |
| POST | /v1/otlp/traces | OTLP/HTTP JSON import, maps `gen_ai.*` attributes |
| GET | /v1/runs, /v1/runs/:id | List, detail with span tree |
| GET | /v1/failures | Grouped by fingerprint, with counts |
| POST | /v1/cases | Create a case from a run |
| GET | /v1/cases | List cases |
| POST | /v1/suite-runs | Store CLI results |
| GET | /healthz | Liveness |

Auth: `Authorization: Bearer <project key>` for ingestion; a single admin password for the UI (session cookie, httpOnly, SameSite=Lax).

## 9. Failure detection (deterministic, no ML)

Rules: span error; tool error; loop (same tool and arguments three or more times); budget (cost or latency over a project limit); empty or refusal output; negative user feedback.
Fingerprint = hash(rule + failing span name + normalized error message), where numbers, ids and quoted strings are replaced by placeholders. Same fingerprint means same cluster.

## 10. Cases, replay and assertions

A case stores input, a cassette (ordered tool results) and assertions:
`contains`, `not_contains`, `regex`, `json_schema`, `tool_called`, `tool_not_called`, `max_steps`, `max_cost_usd`, `max_latency_ms`, and optional `judge` (LLM-as-judge through a provider interface: OpenAI-compatible endpoint, Ollama local, Gemini).
Replay semantic: if the agent calls a tool that is not in the cassette, the case fails with `CASSETTE_MISS` (this catches behaviour changes).

## 11. CLI and CI gate

`postflight run --agent ./agent.ts --cases ./cases --baseline main.json`
Exit codes: 0 pass, 1 regression (a previously passing case now fails), 2 usage or setup error.
Outputs: terminal table, JUnit XML, Markdown summary for pull request comments.
GitHub Action wraps the command and posts the summary.

## 12. Non-functional targets (measured on Day 6, reported honestly in the README)

- Ingest: at least 1,000 spans per second sustained on a laptop (SQLite WAL, batched inserts)
- Trace viewer: 2,000-span run renders and scrolls smoothly
- SDK overhead: under 1 ms per span on the hot path
- Cold start to first trace: under 2 minutes using the README

## 13. Test strategy

Unit (core, SDK, fingerprint, redaction), API (Fastify inject against a temp SQLite), replay (golden cassettes), end-to-end (one Playwright flow: ingest, see failure, promote, run, gate fails), plus CI on every push.

## 14. Plan

- Day 2: monorepo, core schemas, SQLite repo, ingest API, SDK record mode
- Day 3: failure detector, fingerprint, runs and failures API, web trace viewer
- Day 4: cases, replay mode, assertions, CLI
- Day 5: GitHub Action, Docker, demo agent, polish, docs
- Day 6: full tests, load test, security pass
- Day 7: deploy demo, record video, README, release v0.1.0, portfolio and LinkedIn

## References

- LangChain, State of Agent Engineering (June 2026): observability is widespread, evaluation is catching up.
- Cleanlab (2025): fewer than one in three production teams satisfied with observability and guardrails.
- OpenTelemetry GenAI semantic conventions (in development): the reason we accept OTLP but keep our own stable schema.
