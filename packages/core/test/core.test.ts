import { describe, expect, it } from "vitest";
import {
  badgeSvg, chaosVariants, computeCost, detectFailures, evaluateAssertion, fingerprint, normalizeMessage,
  redactDeep, redactString, reliabilityScore, stableStringify, TraceBatchSchema, type Run,
} from "@tapedeck/core";

const run = (over: Partial<Run> = {}): Run => ({
  id: "r1", name: "agent", startedAt: 1000, endedAt: 1500, status: "ok", output: "hello", tags: [], spans: [], ...over,
});
const span = (over: Record<string, unknown> = {}) => ({
  id: "s1", parentId: null, kind: "tool" as const, name: "lookup", startedAt: 1000, endedAt: 1100, status: "ok" as const, ...over,
});

describe("redaction", () => {
  it("removes emails, keys, bearer tokens and valid card numbers", () => {
    const t = redactString("mail me at a.b@example.com key sk-abcdefghijklmnopqrstuv card 4242 4242 4242 4242 Bearer abcdefghijklmnop");
    expect(t).not.toContain("example.com");
    expect(t).not.toContain("sk-abcdef");
    expect(t).toContain("[CARD]");
    expect(t).not.toContain("abcdefghijklmnop");
  });
  it("keeps numbers that are not valid card numbers", () => {
    expect(redactString("order 1234 5678 9012 3456")).toContain("1234 5678 9012 3456");
  });
  it("hides secret-looking keys and recurses", () => {
    const out = redactDeep({ user: { password: "x", note: "mail a@b.co" }, list: ["sk-aaaaaaaaaaaaaaaaaaaa"] }) as any;
    expect(out.user.password).toBe("[REDACTED]");
    expect(out.user.note).toBe("mail [EMAIL]");
    expect(out.list[0]).toBe("[API_KEY]");
  });
});

describe("fingerprint", () => {
  it("groups messages that differ only in ids and numbers", () => {
    const a = fingerprint("tool_error", "lookup", "order 12345 not found in 'EU'");
    const b = fingerprint("tool_error", "lookup", "order 98765 not found in 'US'");
    expect(a).toBe(b);
    expect(a).not.toBe(fingerprint("tool_error", "other", "order 1 not found"));
  });
  it("normalizes uuids", () => {
    expect(normalizeMessage("id 3f2b8c1e-1111-2222-3333-444455556666 failed")).toBe("id <id> failed");
  });
});

describe("stableStringify", () => {
  it("ignores key order", () => {
    expect(stableStringify({ b: 1, a: { d: 1, c: 2 } })).toBe(stableStringify({ a: { c: 2, d: 1 }, b: 1 }));
  });
});

describe("detectFailures", () => {
  it("flags tool errors", () => {
    const f = detectFailures(run({ status: "error", spans: [span({ status: "error", error: { type: "TimeoutError", message: "timed out after 30s" } })] }));
    expect(f.map((x) => x.rule)).toEqual(["tool_error"]);
  });
  it("flags loops at three identical calls", () => {
    const spans = [1, 2, 3].map((i) => span({ id: `s${i}`, input: { id: 7 } }));
    expect(detectFailures(run({ spans })).some((f) => f.rule === "loop")).toBe(true);
    expect(detectFailures(run({ spans: spans.slice(0, 2) })).some((f) => f.rule === "loop")).toBe(false);
  });
  it("flags budget and empty output", () => {
    expect(detectFailures(run({ endedAt: 9000 }), { maxLatencyMs: 1000 }).some((f) => f.rule === "budget")).toBe(true);
    expect(detectFailures(run({ output: "  " })).some((f) => f.rule === "empty_output")).toBe(true);
    expect(detectFailures(run())).toEqual([]);
  });
});

describe("chaos variants", () => {
  it("breaks exactly one entry per variant", () => {
    const cassette = [{ name: "a", args: 1, result: { ok: true } }, { name: "b", args: 2, result: "x" }];
    const v = chaosVariants(cassette);
    expect(v).toHaveLength(10);
    for (const x of v) {
      const changed = x.cassette.filter((e, i) => JSON.stringify(e) !== JSON.stringify(cassette[i]));
      expect(changed).toHaveLength(1);
    }
    expect(v.find((x) => x.mutation === "timeout")!.cassette[0]!.error?.type).toBe("TimeoutError");
  });
  it("caps the number of variants", () => {
    const cassette = Array.from({ length: 20 }, (_, i) => ({ name: `t${i}`, result: i }));
    expect(chaosVariants(cassette, { max: 12 })).toHaveLength(12);
  });
});

describe("reliability score", () => {
  it("uses the published weights", () => {
    expect(reliabilityScore({ passRate: 1, chaosSurvival: 1, stability: 1, budgetOk: 1 }).score).toBe(100);
    expect(reliabilityScore({ passRate: 1, chaosSurvival: 0, stability: 1, budgetOk: 1 }).score).toBe(70);
    expect(reliabilityScore({ passRate: 0.5, chaosSurvival: 0.5, stability: 1, budgetOk: 0 }).score).toBe(50);
  });
  it("re-scales when parts are missing", () => {
    expect(reliabilityScore({ passRate: 0.8 }).score).toBe(80);
    expect(reliabilityScore({ passRate: 1, chaosSurvival: 0 }).score).toBe(63);
  });
  it("renders a badge", () => {
    expect(badgeSvg(93)).toContain("93/100");
  });
});

describe("assertions", () => {
  const outcome = { output: "Refund approved", outputText: "Refund approved", steps: 3, toolCalls: [{ name: "lookup", args: {} }], costUsd: 0.001, latencyMs: 50 };
  it("checks text", () => {
    expect(evaluateAssertion({ type: "contains", value: "refund" }, outcome).status).toBe("pass");
    expect(evaluateAssertion({ type: "not_contains", value: "approved" }, outcome).status).toBe("fail");
    expect(evaluateAssertion({ type: "regex", pattern: "^refund" }, outcome).status).toBe("pass");
    expect(evaluateAssertion({ type: "regex", pattern: "(" }, outcome).status).toBe("fail");
  });
  it("checks tools and limits", () => {
    expect(evaluateAssertion({ type: "tool_called", name: "lookup" }, outcome).status).toBe("pass");
    expect(evaluateAssertion({ type: "tool_not_called", name: "lookup" }, outcome).status).toBe("fail");
    expect(evaluateAssertion({ type: "max_steps", value: 2 }, outcome).status).toBe("fail");
    expect(evaluateAssertion({ type: "max_cost_usd", value: 0.01 }, outcome).status).toBe("pass");
    expect(evaluateAssertion({ type: "judge", criteria: "polite" }, outcome).status).toBe("skipped");
  });
});

describe("schemas and cost", () => {
  it("rejects bad batches", () => {
    expect(TraceBatchSchema.safeParse({ runs: [] }).success).toBe(false);
    expect(TraceBatchSchema.safeParse({ runs: [{ id: "x" }] }).success).toBe(false);
  });
  it("prices known models and treats unknown as free", () => {
    expect(computeCost("gpt-4o-mini", 1_000_000, 1_000_000)).toBeCloseTo(0.75);
    expect(computeCost("llama3", 1000, 1000)).toBe(0);
  });
});

describe("redaction keeps token counts", () => {
  it("does not hide usage numbers but still hides secrets", () => {
    const out = redactDeep({ usage: { inputTokens: 12, total_tokens: 30 }, access_token: "abc", password: 5 }) as Record<string, unknown>;
    expect(out["usage"]).toEqual({ inputTokens: 12, total_tokens: 30 });
    expect(out["access_token"]).toBe("[REDACTED]");
    expect(out["password"]).toBe(5);
  });
});
