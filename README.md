# Tapedeck

**Record AI agent runs on tape. Replay failures as tests. Break your agent on purpose before users do.**

![Reliability score](docs/screenshots/scores.png)

Most agent tools show you what happened. Tapedeck also answers the next question: *will it keep working when a tool misbehaves?*

1. **Record.** The SDK records every model call and tool call, and redacts emails, keys and card numbers before anything leaves your process.
2. **Replay.** Turn any run into a test case. Tool results come from the recording, so the test needs no network, no API key and costs nothing.
3. **Break it.** Chaos replay changes one tool result at a time (timeout, empty, malformed, wrong type, HTTP 500, slow) and checks whether your agent crashes, loops or gives no answer.
4. **Score it.** You get one 0-100 reliability score, an SVG badge, JUnit and Markdown reports, and a CI gate that fails only on regressions.

## Try it in two minutes

You need Node 22.13 or newer.

```bash
git clone https://github.com/aayu1125/tapedeck.git
cd tapedeck
npm install
npm run demo
```

The demo starts a server, records 40 sample runs, scores two agents and prints a dashboard address and password. No API key is needed; the demo model runs offline.

| Demo agent | Happy path | Chaos replay | Score |
|---|---|---|---|
| `agent.mjs` (checks what tools return) | 4 of 4 pass | 0 failures | **100** |
| `fragile.mjs` (trusts every tool result) | 4 of 4 pass | 20 failures (TypeError, TimeoutError) | **76** |

Both agents pass every normal test. Only chaos replay shows which one is fragile.

## Use it in your agent

```js
import { Tapedeck } from "@tapedeck/sdk";
const td = new Tapedeck({ endpoint: "http://localhost:4318", apiKey: process.env.TAPEDECK_API_KEY });

await td.run("support-agent", { input }, async (ctx) => {
  const order = await ctx.tool("lookup_order", { id }, () => api.getOrder(id));
  const reply = await ctx.llm("write_reply", { model: "gpt-4o-mini", input: order }, () => callModel(order));
  return reply.text;
});
```

Recording never throws into your agent. If the server is down, runs are dropped and counted in `td.stats`.

Run the same agent file as a test (it must `export default async function agent(input, ctx)`):

```bash
tapedeck pull --out cases                       # download the cases you saved in the dashboard
tapedeck run --agent agent.mjs --cases cases --chaos --fail-under 90
```

Exit codes: `0` ok, `1` regression or failing cases, `2` wrong usage. With `--baseline results.json`, only cases that passed before and fail now break the build. The command writes `results.json`, `junit.xml`, `summary.md` and `reliability.svg`.

## What you see

| Run timeline and "make it a test" | Failures grouped by cause |
|---|---|
| ![Run](docs/screenshots/run.png) | ![Failures](docs/screenshots/failures.png) |

## How it differs from related tools

Tools such as Langfuse, LangSmith, Braintrust and Arize Phoenix are mature and do much more: prompt management, datasets, human review, hosted teams. Tapedeck is smaller and does a few things differently.

| | Tapedeck | Typical tracing platform |
|---|---|---|
| Setup | One Node process, SQLite file, no other services | Hosted account or several containers |
| Tests from real runs | One click, replays offline from a tape | Usually needs a dataset and live calls |
| Breaks your tools on purpose | Yes (chaos replay) | Usually not |
| One number for CI | Reliability score and badge | Per-metric evals |
| Languages | Node and TypeScript SDK. OTLP import for others | Many SDKs |

If you need prompt versioning, team workflows or a hosted service, use one of those. Tapedeck is for the question "does my agent survive a bad day".

## How it works

- **Deterministic replay.** A tool call is matched by name and stable-sorted arguments against the first unused recording. A call with no match fails with `CassetteMiss`; chaos counts that as "unverifiable" and leaves it out of the score instead of guessing.
- **Failure rules** (no AI involved): error, tool error, loop (3 or more identical tool calls), budget, empty output. Failures with the same rule, step and normalised message share one fingerprint, so a thousand timeouts show as one row.
- **Score.** Tests passing 50%, survives broken tools 30%, same answer on repeats 10%, within cost and time budget 10%. Only measured parts count, and the weights are re-scaled.
- **Storage.** SQLite in WAL mode through Node's built-in `node:sqlite`. No native add-ons.
- **Import.** `POST /v1/otlp/traces` accepts OTLP/HTTP JSON with `gen_ai.*` attributes, one trace becomes one run.
- **Optional judge.** Set `TAPEDECK_JUDGE_URL`, `TAPEDECK_JUDGE_MODEL`, `TAPEDECK_JUDGE_KEY` to grade answers with any OpenAI-compatible endpoint.

See [docs/DESIGN.md](docs/DESIGN.md), [docs/THREAT-MODEL.md](docs/THREAT-MODEL.md) and the decisions in [docs/adr](docs/adr).

## Performance

Measured with `npm run loadtest` on a cloud sandbox (Node 22, one process, SQLite on local disk, 8 concurrent clients, batches of 50 runs, 6 spans per run):

| Measure | Result |
|---|---|
| Spans ingested | 120,000 in 2.2 s (about 55,000 per second) |
| Batch latency | p50 41 ms, p95 54 ms, p99 93 ms |
| Listing runs with 20,000 stored | 2.8 ms |
| Database size | 36 MB for 20,000 runs |

Your numbers will differ. Run it yourself before relying on them.

## Security

- The project API key is stored only as a SHA-256 hash. The admin password is hashed with scrypt.
- Dashboard sessions use a signed, HttpOnly, SameSite cookie. Writes from the browser need a custom header (CSRF protection). Login is rate limited.
- Strict Content-Security-Policy, no third-party scripts or fonts, 5 MB request limit.
- Secrets are redacted in the SDK before sending. Token counts are kept; keys named like `password`, `secret`, `token`, `api_key` are replaced.
- The server listens on `127.0.0.1` by default. Put it behind HTTPS and set `TAPEDECK_SECURE_COOKIES=1` before exposing it.

The full list of threats and what is not covered is in [docs/THREAT-MODEL.md](docs/THREAT-MODEL.md).

## Configuration

`TAPEDECK_API_KEY`, `TAPEDECK_ADMIN_PASSWORD` (generated and printed once if empty), `TAPEDECK_DB` (default `./data/tapedeck.db`), `PORT` (4318), `HOST` (127.0.0.1), `TAPEDECK_RETENTION_DAYS` (30), `TAPEDECK_MAX_COST_USD`, `TAPEDECK_MAX_LATENCY_MS`, `TAPEDECK_SECURE_COOKIES`, `TAPEDECK_LOG`.

Docker files are included (`docker compose up`). They have not been run yet because the build machine had no Docker daemon.

## Limits and roadmap

- Node and TypeScript only for now. Other languages can send OTLP.
- The price table is illustrative; unknown models cost 0.
- Not built yet: Postgres adapter, Python SDK, forking a run from any step, publishing to npm.

## Develop

```bash
npm install
npm run build
npm test        # 69 tests: core, SDK, server, CLI and one end-to-end flow
```

MIT licence. Built by Deepak Kumar Kalwar.
