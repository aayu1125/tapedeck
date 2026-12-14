import { fingerprint } from "./fingerprint.js";
import { stableStringify } from "./stable.js";
import type { FailureRule, Run } from "./schemas.js";

export interface Finding {
  rule: FailureRule;
  spanId: string | null;
  detail: string;
  fingerprint: string;
}

export interface DetectOptions {
  maxCostUsd?: number;
  maxLatencyMs?: number;
  loopThreshold?: number;
  totalCostUsd?: number;
}

function isEmpty(v: unknown): boolean {
  if (v === null || v === undefined) return true;
  if (typeof v === "string") return v.trim() === "";
  if (Array.isArray(v)) return v.length === 0;
  if (typeof v === "object") return Object.keys(v as object).length === 0;
  return false;
}

/** Deterministic failure rules. No machine learning, so results are explainable. */
export function detectFailures(run: Run, opts: DetectOptions = {}): Finding[] {
  const out: Finding[] = [];
  const seen = new Set<string>();
  const add = (rule: FailureRule, spanId: string | null, name: string, detail: string) => {
    const fp = fingerprint(rule, name, detail);
    const key = `${rule}|${spanId}|${fp}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ rule, spanId, detail: detail.slice(0, 500), fingerprint: fp });
  };

  for (const s of run.spans) {
    if (s.status === "error") {
      const rule: FailureRule = s.kind === "tool" ? "tool_error" : "error";
      add(rule, s.id, s.name, `${s.error?.type ?? "Error"}: ${s.error?.message ?? "span failed"}`);
    }
  }
  if (run.status === "error" && !out.some((f) => f.rule === "error" || f.rule === "tool_error")) {
    add("error", null, run.name, `${run.error?.type ?? "Error"}: ${run.error?.message ?? "run failed"}`);
  }

  const threshold = opts.loopThreshold ?? 3;
  const counts = new Map<string, { n: number; id: string; name: string }>();
  for (const s of run.spans) {
    if (s.kind !== "tool") continue;
    const key = `${s.name}|${stableStringify(s.input)}`;
    const cur = counts.get(key);
    if (cur) cur.n++;
    else counts.set(key, { n: 1, id: s.id, name: s.name });
  }
  for (const { n, id, name } of counts.values()) {
    if (n >= threshold) add("loop", id, name, `tool ${name} called ${n} times with the same arguments`);
  }

  const duration = run.endedAt - run.startedAt;
  if (opts.maxLatencyMs !== undefined && duration > opts.maxLatencyMs) {
    add("budget", null, run.name, `run took ${duration} ms, limit is ${opts.maxLatencyMs} ms`);
  }
  if (opts.maxCostUsd !== undefined && (opts.totalCostUsd ?? 0) > opts.maxCostUsd) {
    add("budget", null, run.name, `run cost ${(opts.totalCostUsd ?? 0).toFixed(4)} USD, limit is ${opts.maxCostUsd} USD`);
  }

  if (run.status === "ok" && isEmpty(run.output)) add("empty_output", null, run.name, "run finished without an answer");
  return out;
}
