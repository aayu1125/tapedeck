import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { CaseSchema, reliabilityScore, type Case, type Score } from "@tapedeck/core";
import { runCase, type Agent, type CaseResult, type RunOptions } from "./runner.js";

export function loadCases(path: string): Case[] {
  const files = statSync(path).isDirectory() ? readdirSync(path).filter((f) => f.endsWith(".json")).sort().map((f) => join(path, f)) : [path];
  const out: Case[] = [];
  for (const f of files) {
    const raw = JSON.parse(readFileSync(f, "utf8")) as unknown;
    for (const item of Array.isArray(raw) ? raw : [raw]) {
      const r = CaseSchema.safeParse(item);
      if (!r.success) throw new Error(`${f}: invalid case (${r.error.issues[0]?.path.join(".")}: ${r.error.issues[0]?.message})`);
      out.push(r.data);
    }
  }
  return out;
}

export interface SuiteResult {
  createdAt: string;
  commitSha?: string;
  score: Score;
  passed: number;
  failed: number;
  chaos?: { survived: number; failed: number; unverifiable: number };
  cases: CaseResult[];
}

export async function runSuite(agent: Agent, cases: Case[], opts: RunOptions, commitSha?: string): Promise<SuiteResult> {
  const results: CaseResult[] = [];
  for (const c of cases) results.push(await runCase(agent, c, opts));
  const passed = results.filter((r) => r.passed).length;
  const passRate = results.length ? passed / results.length : 1;
  let chaos: SuiteResult["chaos"];
  let chaosSurvival: number | undefined;
  if (opts.chaos) {
    const s = results.reduce((n, r) => n + (r.chaos?.survived ?? 0), 0);
    const f = results.reduce((n, r) => n + (r.chaos?.failed ?? 0), 0);
    const u = results.reduce((n, r) => n + (r.chaos?.unverifiable ?? 0), 0);
    chaos = { survived: s, failed: f, unverifiable: u };
    chaosSurvival = s + f === 0 ? 1 : s / (s + f);
  }
  const stability = opts.repeat > 1 && results.length ? results.filter((r) => r.stable).length / results.length : undefined;
  const budgeted = results.filter((r) => r.withinBudget !== null);
  const budgetOk = budgeted.length ? budgeted.filter((r) => r.withinBudget).length / budgeted.length : undefined;
  const score = reliabilityScore({ passRate, ...(chaosSurvival !== undefined && { chaosSurvival }), ...(stability !== undefined && { stability }), ...(budgetOk !== undefined && { budgetOk }) });
  return { createdAt: new Date().toISOString(), ...(commitSha && { commitSha }), score, passed, failed: results.length - passed, ...(chaos && { chaos }), cases: results };
}

/** A case counts as a regression when it passed in the baseline and fails now. */
export function findRegressions(current: SuiteResult, baseline: SuiteResult | undefined): { regressions: string[]; scoreDrop: number } {
  if (!baseline) return { regressions: [], scoreDrop: 0 };
  const before = new Map(baseline.cases.map((c) => [c.id, c]));
  const regressions = current.cases.filter((c) => !c.passed && before.get(c.id)?.passed).map((c) => c.id);
  return { regressions, scoreDrop: baseline.score.score - current.score.score };
}
