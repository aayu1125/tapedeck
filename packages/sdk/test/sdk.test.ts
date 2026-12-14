import { describe, expect, it } from "vitest";
import { cassetteFromSpans, CassetteMiss, RunContext, Tapedeck, extractUsage } from "@tapedeck/sdk";

describe("RunContext (record)", () => {
  it("records nested spans, tokens and errors", async () => {
    const ctx = new RunContext();
    await ctx.span("plan", "agent", async () => {
      await ctx.llm("draft", { model: "gpt-4o-mini", input: "hi" }, async () => ({ text: "x", usage: { prompt_tokens: 10, completion_tokens: 5 } }));
      await ctx.tool("lookup", { id: 1 }, async () => ({ ok: true }));
      await expect(ctx.tool("flaky", {}, async () => { throw new TypeError("boom"); })).rejects.toThrow("boom");
    });
    const [plan, llm, tool, flaky] = ctx.spans;
    expect(plan!.parentId).toBeNull();
    expect(llm!.parentId).toBe(plan!.id);
    expect([llm!.tokensIn, llm!.tokensOut]).toEqual([10, 5]);
    expect(tool!.output).toEqual({ ok: true });
    expect(flaky!.status).toBe("error");
    expect(flaky!.error).toEqual({ type: "TypeError", message: "boom" });
  });
  it("keeps parents right when work runs in parallel", async () => {
    const ctx = new RunContext();
    await ctx.span("root", "agent", async () => {
      await Promise.all([
        ctx.span("a", "custom", async () => { await new Promise((r) => setTimeout(r, 5)); await ctx.tool("t1", 1, async () => 1); }),
        ctx.span("b", "custom", async () => { await ctx.tool("t2", 2, async () => 2); }),
      ]);
    });
    const byName = Object.fromEntries(ctx.spans.map((s) => [s.name, s]));
    expect(byName["t1"]!.parentId).toBe(byName["a"]!.id);
    expect(byName["t2"]!.parentId).toBe(byName["b"]!.id);
  });
});

describe("RunContext (replay)", () => {
  const cassette = [
    { name: "lookup", args: { id: 1 }, result: { status: "shipped" } },
    { name: "lookup", args: { id: 2 }, error: { type: "TimeoutError", message: "slow" } },
  ];
  it("serves recorded results and never calls the real tool", async () => {
    let called = 0;
    const ctx = new RunContext({ replay: { cassette } });
    const r = await ctx.tool("lookup", { id: 1 }, async () => { called++; return "live"; });
    expect(r).toEqual({ status: "shipped" });
    expect(called).toBe(0);
  });
  it("matches by arguments, not only by order", async () => {
    const ctx = new RunContext({ replay: { cassette } });
    await expect(ctx.tool("lookup", { id: 2 }, async () => 0)).rejects.toMatchObject({ name: "TimeoutError" });
    expect(await ctx.tool("lookup", { id: 1 }, async () => 0)).toEqual({ status: "shipped" });
  });
  it("fails with CassetteMiss for unknown calls and reuse", async () => {
    const ctx = new RunContext({ replay: { cassette } });
    await ctx.tool("lookup", { id: 1 }, async () => 0);
    await expect(ctx.tool("lookup", { id: 1 }, async () => 0)).rejects.toBeInstanceOf(CassetteMiss);
    await expect(ctx.tool("other", {}, async () => 0)).rejects.toBeInstanceOf(CassetteMiss);
  });
  it("can ignore arguments when strictArgs is false", async () => {
    const ctx = new RunContext({ replay: { cassette, strictArgs: false } });
    expect(await ctx.tool("lookup", { id: 999 }, async () => 0)).toEqual({ status: "shipped" });
  });
  it("applies recorded delays", async () => {
    const slept: number[] = [];
    const ctx = new RunContext({ replay: { cassette: [{ name: "t", args: null, result: 1, delayMs: 800 }], sleep: async (ms) => { slept.push(ms); } } });
    await ctx.tool("t", null, async () => 0);
    expect(slept).toEqual([800]);
  });
  it("builds a cassette from a recorded run", async () => {
    const ctx = new RunContext();
    await ctx.tool("a", { x: 1 }, async () => "ra");
    await ctx.tool("b", null, async () => { throw new Error("bad"); }).catch(() => undefined);
    expect(cassetteFromSpans(ctx.spans)).toEqual([
      { name: "a", args: { x: 1 }, result: "ra" },
      { name: "b", args: null, error: { type: "Error", message: "bad" } },
    ]);
  });
});

describe("usage extraction", () => {
  it("understands several shapes", () => {
    expect(extractUsage({ usage: { inputTokens: 3, outputTokens: 4 } })).toEqual({ tokensIn: 3, tokensOut: 4 });
    expect(extractUsage({ usage: { prompt_tokens: 1, completion_tokens: 2 } })).toEqual({ tokensIn: 1, tokensOut: 2 });
    expect(extractUsage("text")).toEqual({});
  });
});

describe("Tapedeck client", () => {
  it("sends redacted runs in batches and never throws into the agent", async () => {
    const bodies: any[] = [];
    const td = new Tapedeck({ endpoint: "http://x", apiKey: "k", fetch: (async (_u: any, init: any) => { bodies.push(JSON.parse(init.body)); return new Response("{}", { status: 200 }); }) as any });
    const out = await td.run("agent", { input: "mail a@b.com" }, async (ctx) => { await ctx.tool("t", { key: "sk-aaaaaaaaaaaaaaaaaaaaaaaa" }, async () => "ok"); return "done"; });
    expect(out).toBe("done");
    await td.shutdown();
    expect(bodies).toHaveLength(1);
    const run = bodies[0].runs[0];
    expect(run.input).toBe("mail [EMAIL]");
    expect(run.spans[0].input.key).toBe("[API_KEY]");
    expect(td.stats.sent).toBe(1);
  });
  it("records failures and rethrows the original error", async () => {
    const bodies: any[] = [];
    const td = new Tapedeck({ endpoint: "http://x", apiKey: "k", fetch: (async (_u: any, init: any) => { bodies.push(JSON.parse(init.body)); return new Response("{}"); }) as any });
    await expect(td.run("agent", {}, async () => { throw new RangeError("nope"); })).rejects.toThrow("nope");
    await td.shutdown();
    expect(bodies[0].runs[0]).toMatchObject({ status: "error", error: { type: "RangeError" } });
  });
  it("survives a dead server and counts dropped runs", async () => {
    const td = new Tapedeck({ endpoint: "http://x", apiKey: "k", fetch: (async () => { throw new Error("down"); }) as any });
    await td.run("agent", {}, async () => 1);
    await td.shutdown();
    expect(td.stats).toMatchObject({ sent: 0, dropped: 1, failedRequests: 1 });
  });
  it("does nothing when disabled", async () => {
    let calls = 0;
    const td = new Tapedeck({ enabled: false, endpoint: "http://x", apiKey: "k", fetch: (async () => { calls++; return new Response("{}"); }) as any });
    expect(await td.run("agent", {}, async () => 5)).toBe(5);
    await td.shutdown();
    expect(calls).toBe(0);
  });
});
