import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { badgeSvg } from "@tapedeck/core";
import { loadAgent, type RunOptions } from "./runner.js";
import { findRegressions, loadCases, runSuite, type SuiteResult } from "./suite.js";
import { toJUnit, toMarkdown, toTerminal } from "./report.js";
import { makeJudge } from "./judge.js";

export const HELP = `tapedeck - record AI agent runs, replay failures as tests, break your agent on purpose

Usage:
  tapedeck run --agent <file.mjs> --cases <dir|file.json> [options]
  tapedeck pull --out <dir> [--endpoint <url>] [--key <key>]
  tapedeck badge [--from <results.json>] [--out <file.svg>]
  tapedeck init [--dir <folder>]

run options:
  --chaos               also break each tool result on purpose and check the agent survives
  --repeat <n>          run each case n times to measure stability (default 3)
  --baseline <file>     results.json from the main branch; only regressions fail the build
  --fail-under <score>  fail when the reliability score is below this number
  --max-steps <n>       step limit per run (default 30)
  --max-cost <usd>      cost budget per case
  --max-latency <ms>    latency budget per case
  --timeout <ms>        stop an agent that takes longer than this (default 5000)
  --max-variants <n>    chaos variants per case (default 30)
  --loose-args          match recorded tool calls by name only
  --out <dir>           where to write results.json, junit.xml, summary.md, reliability.svg (default tapedeck-results)
  --commit <sha>        label the result with a commit
  --endpoint, --key     send the result to a Tapedeck server (or set TAPEDECK_ENDPOINT, TAPEDECK_API_KEY)

Exit codes: 0 ok, 1 regression or failing cases, 2 usage or setup error.
`;

export interface Io { out: (s: string) => void; err: (s: string) => void; env: NodeJS.ProcessEnv; fetch?: typeof fetch }

const num = (v: string | undefined, d: number): number => {
  if (v === undefined) return d;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) throw new Error(`"${v}" is not a valid number`);
  return n;
};

export async function main(argv: string[], io: Io): Promise<number> {
  const [cmd, ...rest] = argv;
  if (!cmd || cmd === "help" || cmd === "--help" || cmd === "-h") { io.out(HELP); return cmd ? 0 : 2; }
  try {
    switch (cmd) {
      case "run": return await runCmd(rest, io);
      case "pull": return await pullCmd(rest, io);
      case "badge": return badgeCmd(rest, io);
      case "init": return initCmd(rest, io);
      default: io.err(`Unknown command "${cmd}".\n\n${HELP}`); return 2;
    }
  } catch (e) {
    io.err(`Error: ${(e as Error).message}`);
    return 2;
  }
}

async function runCmd(args: string[], io: Io): Promise<number> {
  const { values: v } = parseArgs({
    args, allowPositionals: false,
    options: {
      agent: { type: "string" }, cases: { type: "string" }, chaos: { type: "boolean" }, repeat: { type: "string" }, baseline: { type: "string" },
      "fail-under": { type: "string" }, "max-steps": { type: "string" }, "max-cost": { type: "string" }, "max-latency": { type: "string" },
      timeout: { type: "string" }, "max-variants": { type: "string" }, "loose-args": { type: "boolean" }, out: { type: "string" },
      commit: { type: "string" }, endpoint: { type: "string" }, key: { type: "string" },
    },
  });
  if (!v.agent || !v.cases) throw new Error("--agent and --cases are required (see tapedeck --help)");
  if (!existsSync(v.agent)) throw new Error(`agent file not found: ${v.agent}`);
  if (!existsSync(v.cases)) throw new Error(`cases not found: ${v.cases}`);

  const agent = await loadAgent(v.agent);
  const cases = loadCases(v.cases);
  if (cases.length === 0) throw new Error(`no case files (*.json) found in ${v.cases}`);
  const judge = makeJudge(io.env, io.fetch);
  const opts: RunOptions = {
    repeat: Math.max(1, Math.round(num(v.repeat, 3))),
    chaos: Boolean(v.chaos),
    maxVariants: Math.max(1, Math.round(num(v["max-variants"], 30))),
    timeoutMs: num(v.timeout, 5000),
    strictArgs: !v["loose-args"],
    maxSteps: Math.round(num(v["max-steps"], 30)),
    ...(v["max-cost"] !== undefined && { maxCostUsd: num(v["max-cost"], 0) }),
    ...(v["max-latency"] !== undefined && { maxLatencyMs: num(v["max-latency"], 0) }),
    ...(judge && { judge }),
  };
  const commit = v.commit ?? io.env["GITHUB_SHA"];
  const result = await runSuite(agent, cases, opts, commit);

  let baseline: SuiteResult | undefined;
  if (v.baseline) {
    if (!existsSync(v.baseline)) io.err(`note: baseline ${v.baseline} not found, treating every failing case as new`);
    else baseline = JSON.parse(readFileSync(v.baseline, "utf8")) as SuiteResult;
  }
  const gate = findRegressions(result, baseline);

  const out = resolve(v.out ?? "tapedeck-results");
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, "results.json"), JSON.stringify(result, null, 2));
  writeFileSync(join(out, "junit.xml"), toJUnit(result));
  writeFileSync(join(out, "summary.md"), toMarkdown(result, gate));
  writeFileSync(join(out, "reliability.svg"), badgeSvg(result.score.score));
  io.out(toTerminal(result));
  io.out(`\nFiles written to ${out}`);

  const endpoint = v.endpoint ?? io.env["TAPEDECK_ENDPOINT"];
  const key = v.key ?? io.env["TAPEDECK_API_KEY"];
  if (endpoint && key) {
    try {
      const r = await (io.fetch ?? fetch)(`${endpoint.replace(/\/$/, "")}/v1/suite-runs`, {
        method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
        body: JSON.stringify({ score: result.score.score, passed: result.passed, failed: result.failed, ...(commit && { commitSha: commit }), payload: result }),
        signal: AbortSignal.timeout(10_000),
      });
      io.out(r.ok ? "Result sent to the Tapedeck server." : `warning: server answered HTTP ${r.status}`);
    } catch (e) {
      io.err(`warning: could not send result to server (${(e as Error).message})`);
    }
  }

  const failUnder = v["fail-under"] !== undefined ? num(v["fail-under"], 0) : undefined;
  let code = 0;
  if (baseline) {
    if (gate.regressions.length) { io.err(`\nREGRESSION: ${gate.regressions.length} case(s) passed before and fail now: ${gate.regressions.join(", ")}`); code = 1; }
  } else if (result.failed > 0) {
    io.err(`\n${result.failed} case(s) failed.`);
    code = 1;
  }
  if (failUnder !== undefined && result.score.score < failUnder) { io.err(`\nScore ${result.score.score} is below the required ${failUnder}.`); code = 1; }
  return code;
}

async function pullCmd(args: string[], io: Io): Promise<number> {
  const { values: v } = parseArgs({ args, options: { out: { type: "string" }, endpoint: { type: "string" }, key: { type: "string" } } });
  const endpoint = v.endpoint ?? io.env["TAPEDECK_ENDPOINT"];
  const key = v.key ?? io.env["TAPEDECK_API_KEY"];
  if (!endpoint || !key) throw new Error("pull needs --endpoint and --key (or TAPEDECK_ENDPOINT and TAPEDECK_API_KEY)");
  const res = await (io.fetch ?? fetch)(`${endpoint.replace(/\/$/, "")}/v1/cases`, { headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`server answered HTTP ${res.status}`);
  const { cases } = (await res.json()) as { cases: Array<{ id: string; title: string } & Record<string, unknown>> };
  const dir = resolve(v.out ?? "tapedeck/cases");
  mkdirSync(dir, { recursive: true });
  for (const c of cases) {
    const { createdAt: _createdAt, ...clean } = c as Record<string, unknown>;
    const slug = c.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 50) || "case";
    writeFileSync(join(dir, `${slug}-${c.id.slice(0, 8)}.json`), JSON.stringify(clean, null, 2));
  }
  io.out(`Saved ${cases.length} case(s) to ${dir}`);
  return 0;
}

function badgeCmd(args: string[], io: Io): number {
  const { values: v } = parseArgs({ args, options: { from: { type: "string" }, out: { type: "string" } } });
  const from = v.from ?? "tapedeck-results/results.json";
  if (!existsSync(from)) throw new Error(`results file not found: ${from} (run \`tapedeck run\` first)`);
  const r = JSON.parse(readFileSync(from, "utf8")) as SuiteResult;
  const out = v.out ?? "reliability.svg";
  writeFileSync(out, badgeSvg(r.score.score));
  io.out(`Badge written to ${out} (${r.score.score}/100)`);
  return 0;
}

const SAMPLE_AGENT = `// A tiny agent. Tapedeck gives you ctx so every model and tool call is recorded and replayable.
export default async function agent(input, ctx) {
  const order = await ctx.tool("lookup_order", { id: input.orderId }, async () => {
    throw new Error("replace this with your real tool call");
  });
  if (!order || typeof order.status !== "string") return "I could not find that order. A person will follow up.";
  return \`Your order is \${order.status}.\`;
}
`;

const SAMPLE_CASE = {
  id: "order-status",
  title: "Order status is reported",
  input: { orderId: 42 },
  cassette: [{ name: "lookup_order", args: { id: 42 }, result: { status: "shipped" } }],
  assertions: [{ type: "contains", value: "shipped" }, { type: "max_steps", value: 5 }],
};

function initCmd(args: string[], io: Io): number {
  const { values: v } = parseArgs({ args, options: { dir: { type: "string" } } });
  const dir = resolve(v.dir ?? "tapedeck");
  mkdirSync(join(dir, "cases"), { recursive: true });
  const agent = join(dir, "agent.mjs");
  const sample = join(dir, "cases", "order-status.json");
  if (!existsSync(agent)) writeFileSync(agent, SAMPLE_AGENT);
  if (!existsSync(sample)) writeFileSync(sample, JSON.stringify(SAMPLE_CASE, null, 2));
  io.out(`Created ${dir}\nTry it:  tapedeck run --agent ${join(v.dir ?? "tapedeck", "agent.mjs")} --cases ${join(v.dir ?? "tapedeck", "cases")} --chaos`);
  return 0;
}
