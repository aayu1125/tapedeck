import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import {
  chaosVariants, computeCost, evaluateAssertions, stableStringify, toText, type Assertion, type AssertionResult, type Case, type CassetteEntry, type Mutation, type Outcome, type PriceTable, DEFAULT_PRICES,
} from "@tapedeck/core";
import { CassetteMiss, RunContext, type Ctx } from "@tapedeck/sdk";

export type Agent = (input: unknown, ctx: Ctx) => Promise<unknown>;

export async function loadAgent(path: string): Promise<Agent> {
  const mod = (await import(pathToFileURL(resolve(path)).href)) as { default?: unknown; agent?: unknown };
  const fn = mod.default ?? mod.agent;
  if (typeof fn !== "function") throw new Error(`${path} must export a function: export default async function agent(input, ctx) { ... }`);
  return fn as Agent;
}

export interface Execution {
  ok: boolean;
  /** error thrown by the agent, if any */
  error?: { type: string; message: string };
  outcome: Outcome;
  spansTotal: number;
  repeatedCall?: string;
  cassetteMiss: boolean;
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let t: NodeJS.Timeout;
  const timeout = new Promise<never>((_, rej) => { t = setTimeout(() => rej(Object.assign(new Error(`agent did not finish within ${ms} ms`), { name: "AgentTimeout" })), ms); });
  return Promise.race([p, timeout]).finally(() => clearTimeout(t));
}

export async function execute(agent: Agent, input: unknown, cassette: CassetteEntry[], o: { timeoutMs: number; strictArgs: boolean; prices: PriceTable; sleep?: (ms: number) => Promise<void> }): Promise<Execution> {
  const ctx = new RunContext({ replay: { cassette, strictArgs: o.strictArgs, ...(o.sleep && { sleep: o.sleep }) } });
  const t0 = performance.now();
  let output: unknown;
  let error: Execution["error"];
  try {
    output = await withTimeout(Promise.resolve(agent(structuredClone(input), ctx)), o.timeoutMs);
  } catch (e) {
    error = e instanceof Error ? { type: e.name || "Error", message: e.message } : { type: "Error", message: String(e) };
  }
  const latencyMs = performance.now() - t0;
  const steps = ctx.spans.filter((s) => s.kind === "llm" || s.kind === "tool").length;
  const toolSpans = ctx.spans.filter((s) => s.kind === "tool");
  const costUsd = ctx.spans.reduce((n, s) => n + computeCost(s.model, s.tokensIn, s.tokensOut, o.prices), 0);
  const counts = new Map<string, number>();
  let repeatedCall: string | undefined;
  for (const s of toolSpans) {
    const k = `${s.name}(${stableStringify(s.input ?? null)})`;
    const n = (counts.get(k) ?? 0) + 1;
    counts.set(k, n);
    if (n > 2 && !repeatedCall) repeatedCall = k;
  }
  return {
    ok: !error,
    ...(error && { error }),
    outcome: { output, outputText: toText(output), steps, toolCalls: toolSpans.map((s) => ({ name: s.name, args: s.input })), costUsd, latencyMs, ...(error && { error: `${error.type}: ${error.message}` }) },
    spansTotal: ctx.spans.length,
    ...(repeatedCall && { repeatedCall }),
    cassetteMiss: error?.type === "CassetteMiss" || error instanceof CassetteMiss,
  };
}

export interface ChaosResult { id: string; description: string; verdict: "survived" | "failed" | "unverifiable"; reason: string }

export interface CaseResult {
  id: string;
  title: string;
  passed: boolean;
  stable: boolean;
  withinBudget: boolean | null;
  assertions: AssertionResult[];
  error?: string;
  steps: number;
  costUsd: number;
  latencyMs: number;
  output: string;
  chaos?: { survived: number; failed: number; unverifiable: number; variants: ChaosResult[] };
}

export interface RunOptions {
  repeat: number;
  chaos: boolean;
  mutations?: Mutation[];
  maxVariants: number;
  timeoutMs: number;
  strictArgs: boolean;
  maxSteps: number;
  maxCostUsd?: number;
  maxLatencyMs?: number;
  prices?: PriceTable;
  judge?: (criteria: string, input: unknown, output: string) => Promise<{ pass: boolean; reason: string }>;
  sleep?: (ms: number) => Promise<void>;
}

export async function runCase(agent: Agent, c: Case, opts: RunOptions): Promise<CaseResult> {
  const prices = opts.prices ?? DEFAULT_PRICES;
  const ex = { timeoutMs: opts.timeoutMs, strictArgs: opts.strictArgs, prices, ...(opts.sleep && { sleep: opts.sleep }) };
  const first = await execute(agent, c.input, c.cassette, ex);

  let results: AssertionResult[] = [];
  if (first.error) {
    results = [{ type: "contains", status: "fail", message: first.cassetteMiss ? `CASSETTE_MISS: ${first.error.message}` : `agent threw ${first.error.type}: ${first.error.message}` }];
  } else {
    results = evaluateAssertions(c.assertions, first.outcome);
    if (opts.maxSteps && first.outcome.steps > opts.maxSteps) results.push({ type: "max_steps", status: "fail", message: `${first.outcome.steps} steps, global limit is ${opts.maxSteps}` });
    results = await Promise.all(results.map(async (r, i) => {
      const a = c.assertions[i] as Assertion | undefined;
      if (r.type !== "judge" || a?.type !== "judge") return r;
      if (!opts.judge) return r;
      try {
        const v = await opts.judge(a.criteria, c.input, first.outcome.outputText);
        return { type: "judge" as const, status: v.pass ? ("pass" as const) : ("fail" as const), message: `judge: ${v.reason}` };
      } catch (e) {
        return { type: "judge" as const, status: "fail" as const, message: `judge failed: ${(e as Error).message}` };
      }
    }));
  }
  const passed = results.every((r) => r.status !== "fail");

  let stable = true;
  for (let i = 1; i < opts.repeat; i++) {
    const again = await execute(agent, c.input, c.cassette, ex);
    const againPassed = !again.error && evaluateAssertions(c.assertions, again.outcome).every((r) => r.status !== "fail");
    if (againPassed !== passed || again.outcome.outputText !== first.outcome.outputText) { stable = false; break; }
  }

  const maxLat = opts.maxLatencyMs;
  const maxCost = opts.maxCostUsd;
  const budgetSet = maxLat !== undefined || maxCost !== undefined;
  const withinBudget = budgetSet ? (maxLat === undefined || first.outcome.latencyMs <= maxLat) && (maxCost === undefined || first.outcome.costUsd <= maxCost) : null;

  const res: CaseResult = {
    id: c.id, title: c.title, passed, stable, withinBudget, assertions: results,
    ...(first.error && { error: `${first.error.type}: ${first.error.message}` }),
    steps: first.outcome.steps, costUsd: first.outcome.costUsd, latencyMs: Math.round(first.outcome.latencyMs), output: first.outcome.outputText.slice(0, 500),
  };

  if (opts.chaos) {
    const variants: ChaosResult[] = [];
    for (const v of chaosVariants(c.cassette, { ...(opts.mutations && { mutations: opts.mutations }), max: opts.maxVariants })) {
      const r = await execute(agent, c.input, v.cassette, ex);
      let verdict: ChaosResult["verdict"] = "survived";
      let reason = "returned an answer";
      if (r.cassetteMiss) { verdict = "unverifiable"; reason = "agent called a tool that was not recorded (for example a fallback)"; }
      else if (r.error) { verdict = "failed"; reason = `crashed: ${r.error.type}: ${r.error.message}`.slice(0, 200); }
      else if (r.repeatedCall) { verdict = "failed"; reason = `looped on ${r.repeatedCall}`.slice(0, 200); }
      else if (r.outcome.steps > opts.maxSteps) { verdict = "failed"; reason = `${r.outcome.steps} steps, limit ${opts.maxSteps}`; }
      else if (r.outcome.outputText.trim() === "" || r.outcome.outputText === "undefined" || r.outcome.outputText === "null") { verdict = "failed"; reason = "returned no answer"; }
      variants.push({ id: v.id, description: v.description, verdict, reason });
    }
    res.chaos = {
      survived: variants.filter((v) => v.verdict === "survived").length,
      failed: variants.filter((v) => v.verdict === "failed").length,
      unverifiable: variants.filter((v) => v.verdict === "unverifiable").length,
      variants,
    };
  }
  return res;
}
