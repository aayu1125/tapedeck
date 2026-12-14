import type { Assertion } from "./schemas.js";

export interface Outcome {
  output: unknown;
  outputText: string;
  steps: number;
  toolCalls: Array<{ name: string; args: unknown }>;
  costUsd: number;
  latencyMs: number;
  error?: string;
}

export interface AssertionResult {
  type: Assertion["type"];
  status: "pass" | "fail" | "skipped";
  message: string;
}

export function toText(v: unknown): string {
  if (typeof v === "string") return v;
  if (v === undefined) return "";
  try {
    return JSON.stringify(v) ?? "";
  } catch {
    return String(v);
  }
}

const res = (type: Assertion["type"], ok: boolean, pass: string, fail: string): AssertionResult => ({
  type,
  status: ok ? "pass" : "fail",
  message: ok ? pass : fail,
});

export function evaluateAssertion(a: Assertion, o: Outcome): AssertionResult {
  const text = o.outputText;
  switch (a.type) {
    case "contains":
      return res(a.type, text.toLowerCase().includes(a.value.toLowerCase()), `answer contains "${a.value}"`, `answer does not contain "${a.value}"`);
    case "not_contains":
      return res(a.type, !text.toLowerCase().includes(a.value.toLowerCase()), `answer avoids "${a.value}"`, `answer contains forbidden text "${a.value}"`);
    case "regex": {
      let ok = false;
      try {
        ok = new RegExp(a.pattern, "i").test(text);
      } catch {
        return { type: a.type, status: "fail", message: `invalid regex ${a.pattern}` };
      }
      return res(a.type, ok, `answer matches /${a.pattern}/`, `answer does not match /${a.pattern}/`);
    }
    case "is_json": {
      try {
        JSON.parse(text);
        return res(a.type, true, "answer is valid JSON", "");
      } catch {
        return res(a.type, false, "", "answer is not valid JSON");
      }
    }
    case "json_has_keys": {
      try {
        const obj = typeof o.output === "object" && o.output !== null ? o.output : JSON.parse(text);
        const missing = a.keys.filter((k) => !(k in (obj as object)));
        return res(a.type, missing.length === 0, `answer has keys ${a.keys.join(", ")}`, `answer is missing keys: ${missing.join(", ")}`);
      } catch {
        return res(a.type, false, "", "answer is not a JSON object");
      }
    }
    case "tool_called":
      return res(a.type, o.toolCalls.some((t) => t.name === a.name), `tool ${a.name} was called`, `tool ${a.name} was never called`);
    case "tool_not_called":
      return res(a.type, !o.toolCalls.some((t) => t.name === a.name), `tool ${a.name} was not called`, `tool ${a.name} was called but must not be`);
    case "max_steps":
      return res(a.type, o.steps <= a.value, `${o.steps} steps (limit ${a.value})`, `${o.steps} steps, limit is ${a.value}`);
    case "max_cost_usd":
      return res(a.type, o.costUsd <= a.value, `cost ${o.costUsd.toFixed(5)} USD`, `cost ${o.costUsd.toFixed(5)} USD, limit ${a.value}`);
    case "max_latency_ms":
      return res(a.type, o.latencyMs <= a.value, `${Math.round(o.latencyMs)} ms`, `${Math.round(o.latencyMs)} ms, limit ${a.value} ms`);
    case "judge":
      return { type: a.type, status: "skipped", message: "judge is evaluated by the CLI when a judge model is configured" };
  }
}

export function evaluateAssertions(list: Assertion[], o: Outcome): AssertionResult[] {
  return list.map((a) => evaluateAssertion(a, o));
}
