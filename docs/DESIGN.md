# Tapedeck: design (Day 1)

> Record AI agent runs on tape. Replay any failure as a test. Break your agent on purpose before users do.

Status: draft v1 · Owner: Deepak Kumar Kalwar · Week 1 of the "Trustworthy AI Agents" series

## 1. Problem

Teams that run AI agents can already *see* what their agents do. The harder part is turning what they see into *tests*.
Public survey data shows tracing is common while evaluation lags behind (see "References"). When an agent fails in production, the usual next step is a screenshot in a chat, and the same bug returns two releases later.

## 2. What Tapedeck does (one paragraph)

Add a three-line SDK to an agent. Tapedeck records each run as a tree of steps (model calls, tool calls, retrievals), with tokens, cost, time and errors. It groups similar failures. With one click, a failed run becomes a **case**: the input plus the *recorded tool responses*. A command-line tool replays every case against the new version of the agent, with tools served from the recording, so the result is repeatable and costs nothing. If a case that used to pass now fails, the pull request is blocked.

## 3. Positioning and what makes Tapedeck different

Tracing and eval tools already exist (Langfuse, LangSmith, Braintrust, Phoenix, and small "flight recorder" projects that replay runs). Tapedeck does **not** claim to be first. Like many good tools, it takes a known idea and adds things the others do not combine:

| Signature feature | What it does | Why it matters |
|---|---|---|
| **Chaos replay** | Replays each case many times while *breaking the tools on purpose*: timeout, empty result, malformed JSON, slow response, wrong type | Shows how the agent behaves when the real world misbehaves, before users find out |
| **Reliability score and badge** | One 0-100 score per agent version (pass rate, chaos survival, flakiness, cost). CI publishes an SVG badge for the README | One number a team can track and a visible proof on GitHub |
| **Cassette replay** | Tool results come from the recording, so tests are free, fast and repeatable | No flaky live calls, no API bills |
| **Zero-setup, local-first** | SQLite by default, one command, no account, works with local models | Anyone can try it in two minutes |
| **Failure to test in one click**, then a **CI gate** | Promote a failed run to a case; the pull request fails if it regresses | Closes the loop teams struggle with |
| **Readable by design** | Small codebase, written decisions (ADRs), threat model | A learning resource, not a black box |

A "Related work" section in the README will name the other tools openly. That is what a professional project does.

## 4. Goals and non-goals

Goals (Week 1): SDK, ingestion API, trace viewer, failure grouping, case promotion, replay runner, CLI, GitHub Action, Docker, docs, tests, CI.
Non-goals: multi-tenant billing, user management beyond one admin, hosted cloud, auto-instrumentation for every framework, ML-based clustering.
Stretch: time-travel fork (edit a tool result at one span and re-run), Postgres adapter, Python SDK, OTLP import polish.

## 5. Architecture

```mermaid
flowchart LR
  A[Your agent + @tapedeck/sdk] -->|batched JSON / OTLP| B[Ingest API - Fastify]
  B --> C[(SQLite WAL; Postgres later)]
  C --> D[Failure detector + fingerprint]
  C --> E[Web UI - React]
  E -->|promote failure| F[Case store]
  F --> G[CLI: tapedeck run]
  G -->|replay with cassette| A
  G --> H[JUnit + Markdown + exit code]
  H --> I[GitHub Action: PR gate]
```

Monorepo (pnpm workspaces):

```
packages/core     shared types, zod schemas, fingerprint, cost table
packages/sdk      @tapedeck/sdk: trace(), span(), wrap helpers, redaction, batching
packages/cli      tapedeck run | init | export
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
import { tapedeck } from "@tapedeck/sdk";
const pf = tapedeck({ endpoint, apiKey });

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
`contains`, `not_contains`, `regex`, `is_json`, `json_has_keys`, `tool_called`, `tool_not_called`, `max_steps`, `max_cost_usd`, `max_latency_ms`, and optional `judge` (LLM-as-judge through a provider interface: OpenAI-compatible endpoint, Ollama local, Gemini).
Replay semantic: if the agent calls a tool that is not in the cassette, the case fails with `CASSETTE_MISS` (this catches behaviour changes).

## 10b. Chaos replay and reliability score

For each case, the runner makes variants of the cassette by changing one tool result at a time:
`timeout` (throws after delay), `empty` (null or empty list), `malformed` (broken JSON), `wrong_type` (string instead of object), `slow` (adds latency), `error_500` (tool error).
The agent should not crash, loop, or invent data. Assertions per variant: no unhandled exception, step count within limit, no repeated identical tool call more than twice, and (optional judge) answer does not claim facts the failed tool did not return.
**Reliability score (0-100)** = 50 percent case pass rate + 30 percent chaos survival + 10 percent stability across 5 repeated runs + 10 percent cost and latency within budget. The formula is published in the docs so it is transparent. `tapedeck badge` writes `reliability.svg`.

## 11. CLI and CI gate

`tapedeck run --agent ./agent.ts --cases ./cases --baseline main.json`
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
- Day 4: cases, replay mode, assertions, chaos variants, reliability score, CLI
- Day 5: GitHub Action, Docker, demo agent, polish, docs
- Day 6: full tests, load test, security pass
- Day 7: deploy demo, record video, README, release v0.1.0, portfolio and LinkedIn

## References

- LangChain, State of Agent Engineering (June 2026): observability is widespread, evaluation is catching up.
- Cleanlab (2025): fewer than one in three production teams satisfied with observability and guardrails.
- OpenTelemetry GenAI semantic conventions (in development): the reason we accept OTLP but keep our own stable schema.
