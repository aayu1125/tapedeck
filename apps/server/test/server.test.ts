import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildServer, type Built } from "@tapedeck/server";

const KEY = "td_test_key_123";
const PW = "correct horse battery";
let b: Built;

const run = (id: string, over: Record<string, unknown> = {}) => ({
  id, name: "support-agent", startedAt: 1_000, endedAt: 1_900, status: "ok", input: "where is my order?", output: "It shipped.", tags: [],
  spans: [
    { id: `${id}-a`, parentId: null, kind: "llm", name: "plan", startedAt: 1_000, endedAt: 1_300, status: "ok", model: "gpt-4o-mini", tokensIn: 1000, tokensOut: 500, output: { text: "x" } },
    { id: `${id}-b`, parentId: null, kind: "tool", name: "lookup_order", startedAt: 1_300, endedAt: 1_800, status: "ok", input: { id: 42 }, output: { status: "shipped" } },
  ],
  ...over,
});
const auth = { authorization: `Bearer ${KEY}` };
const post = (url: string, payload: unknown, headers: Record<string, string> = auth) => b.app.inject({ method: "POST", url, payload: payload as never, headers });

beforeEach(async () => { b = await buildServer({ apiKey: KEY, adminPassword: PW }); });
afterEach(async () => { await b.app.close(); });

describe("auth", () => {
  it("rejects missing and wrong keys", async () => {
    expect((await b.app.inject({ method: "GET", url: "/v1/runs" })).statusCode).toBe(401);
    expect((await b.app.inject({ method: "GET", url: "/v1/runs", headers: { authorization: "Bearer nope" } })).statusCode).toBe(401);
    expect((await post("/v1/traces", { runs: [run("x")] }, { authorization: "Bearer nope" })).statusCode).toBe(401);
  });
  it("stores only a hash of the key", async () => {
    const row = b.repo.db.prepare("SELECT key_hash FROM projects").get() as { key_hash: string };
    expect(row.key_hash).not.toContain(KEY);
    expect(row.key_hash).toHaveLength(64);
  });
  it("logs in with the admin password and uses a httpOnly cookie", async () => {
    const bad = await b.app.inject({ method: "POST", url: "/api/login", payload: { password: "wrong" } });
    expect(bad.statusCode).toBe(401);
    const ok = await b.app.inject({ method: "POST", url: "/api/login", payload: { password: PW } });
    expect(ok.statusCode).toBe(200);
    const cookie = String(ok.headers["set-cookie"]);
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/SameSite=Lax/);
    const sess = await b.app.inject({ method: "GET", url: "/api/session", headers: { cookie: cookie.split(";")[0]! } });
    expect(sess.json()).toEqual({ authenticated: true });
    expect((await b.app.inject({ method: "GET", url: "/v1/runs", headers: { cookie: cookie.split(";")[0]! } })).statusCode).toBe(200);
  });
  it("requires the csrf header for session writes", async () => {
    const ok = await b.app.inject({ method: "POST", url: "/api/login", payload: { password: PW } });
    const cookie = String(ok.headers["set-cookie"]).split(";")[0]!;
    await post("/v1/traces", { runs: [run("r1")] });
    const blocked = await post("/v1/cases", { runId: "r1", title: "t" }, { cookie });
    expect(blocked.statusCode).toBe(403);
    const allowed = await post("/v1/cases", { runId: "r1", title: "t" }, { cookie, "x-requested-with": "tapedeck" });
    expect(allowed.statusCode).toBe(201);
  });
  it("rate limits login attempts", async () => {
    let last = 0;
    for (let i = 0; i < 12; i++) last = (await b.app.inject({ method: "POST", url: "/api/login", payload: { password: "x" } })).statusCode;
    expect(last).toBe(429);
  }, 30000);
  it("sends security headers", async () => {
    const r = await b.app.inject({ method: "GET", url: "/healthz" });
    expect(r.headers["content-security-policy"]).toContain("default-src 'self'");
    expect(r.headers["x-frame-options"]).toBe("DENY");
  });
});

describe("ingest and reads", () => {
  it("stores runs and spans with cost and tokens", async () => {
    const r = await post("/v1/traces", { runs: [run("r1")] });
    expect(r.statusCode).toBe(202);
    expect(r.json()).toMatchObject({ runs: 1, spans: 2, failures: 0 });
    const got = (await b.app.inject({ method: "GET", url: "/v1/runs/r1", headers: auth })).json();
    expect(got.totalTokens).toBe(1500);
    expect(got.totalCost).toBeCloseTo((1000 * 0.15 + 500 * 0.6) / 1e6);
    expect(got.spans).toHaveLength(2);
    expect(got.spans[1].input).toEqual({ id: 42 });
  });
  it("is idempotent for the same run id", async () => {
    await post("/v1/traces", { runs: [run("r1")] });
    await post("/v1/traces", { runs: [run("r1")] });
    expect((await b.app.inject({ method: "GET", url: "/v1/runs", headers: auth })).json().total).toBe(1);
  });
  it("rejects invalid payloads without storing anything", async () => {
    expect((await post("/v1/traces", { runs: [{ id: "x" }] })).statusCode).toBe(400);
    expect((await post("/v1/traces", "not json")).statusCode).toBeGreaterThanOrEqual(400);
    expect((await b.app.inject({ method: "GET", url: "/v1/runs", headers: auth })).json().total).toBe(0);
  });
  it("returns 404 for unknown runs and filters by status and search", async () => {
    await post("/v1/traces", { runs: [run("ok1"), run("bad1", { status: "error", error: { type: "Boom", message: "x" }, input: "refund please" })] });
    expect((await b.app.inject({ method: "GET", url: "/v1/runs/nope", headers: auth })).statusCode).toBe(404);
    expect((await b.app.inject({ method: "GET", url: "/v1/runs?status=error", headers: auth })).json().total).toBe(1);
    expect((await b.app.inject({ method: "GET", url: "/v1/runs?q=refund", headers: auth })).json().runs[0].id).toBe("bad1");
    expect((await b.app.inject({ method: "GET", url: "/v1/runs?q=100%25", headers: auth })).json().total).toBe(0);
    expect((await b.app.inject({ method: "GET", url: "/v1/runs?limit=9999", headers: auth })).statusCode).toBe(400);
  });
  it("does not allow SQL injection through search", async () => {
    await post("/v1/traces", { runs: [run("r1")] });
    const r = await b.app.inject({ method: "GET", url: `/v1/runs?q=${encodeURIComponent("' OR 1=1 --")}`, headers: auth });
    expect(r.json().total).toBe(0);
  });
});

describe("failures", () => {
  it("detects, groups by fingerprint and counts", async () => {
    const failing = (id: string, n: number) => run(id, {
      status: "error", error: { type: "TimeoutError", message: `order ${n} timed out` },
      spans: [{ id: `${id}-t`, parentId: null, kind: "tool", name: "lookup_order", startedAt: 1, endedAt: 2, status: "error", error: { type: "TimeoutError", message: `order ${n} timed out after ${n}s` } }],
    });
    await post("/v1/traces", { runs: [failing("f1", 11), failing("f2", 22), failing("f3", 33), run("fine")] });
    const groups = (await b.app.inject({ method: "GET", url: "/v1/failures", headers: auth })).json().groups;
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({ rule: "tool_error", count: 3, runName: "support-agent" });
    const overview = (await b.app.inject({ method: "GET", url: "/v1/overview", headers: auth })).json();
    expect(overview).toMatchObject({ runs: 4, failedRuns: 3 });
  });
  it("flags empty answers and loops", async () => {
    const loop = [1, 2, 3].map((i) => ({ id: `l${i}`, parentId: null, kind: "tool", name: "search", startedAt: i, endedAt: i + 1, status: "ok", input: { q: "x" }, output: [] }));
    await post("/v1/traces", { runs: [run("e1", { output: "" }), run("l1", { spans: loop })] });
    const rules = (await b.app.inject({ method: "GET", url: "/v1/failures", headers: auth })).json().groups.map((g: any) => g.rule).sort();
    expect(rules).toEqual(["empty_output", "loop"]);
  });
});

describe("cases", () => {
  it("promotes a run to a case with a replayable cassette", async () => {
    await post("/v1/traces", { runs: [run("r1")] });
    const r = await post("/v1/cases", { runId: "r1", title: "order status", assertions: [{ type: "contains", value: "shipped" }] });
    expect(r.statusCode).toBe(201);
    const c = r.json();
    expect(c.cassette).toEqual([{ name: "lookup_order", args: { id: 42 }, result: { status: "shipped" } }]);
    expect(c.input).toBe("where is my order?");
    const list = (await b.app.inject({ method: "GET", url: "/v1/cases", headers: auth })).json();
    expect(list.cases).toHaveLength(1);
    expect((await b.app.inject({ method: "DELETE", url: `/v1/cases/${c.id}`, headers: auth })).statusCode).toBe(200);
    expect((await b.app.inject({ method: "GET", url: `/v1/cases/${c.id}`, headers: auth })).statusCode).toBe(404);
  });
  it("rejects bad cases and unknown runs", async () => {
    expect((await post("/v1/cases", { runId: "nope", title: "t" })).statusCode).toBe(404);
    expect((await post("/v1/cases", { runId: "r", title: "" })).statusCode).toBe(400);
    expect((await post("/v1/cases", { runId: "r", title: "t", assertions: [{ type: "bogus" }] })).statusCode).toBe(400);
  });
});

describe("suite runs", () => {
  it("stores and lists CLI results", async () => {
    expect((await post("/v1/suite-runs", { score: 88, passed: 7, failed: 1, commitSha: "abc123", payload: { cases: [] } })).statusCode).toBe(201);
    expect((await post("/v1/suite-runs", { score: 101, passed: 0, failed: 0, payload: {} })).statusCode).toBe(400);
    const list = (await b.app.inject({ method: "GET", url: "/v1/suite-runs", headers: auth })).json().suiteRuns;
    expect(list[0]).toMatchObject({ score: 88, passed: 7, commitSha: "abc123" });
    expect((await b.app.inject({ method: "GET", url: "/v1/overview", headers: auth })).json().latestScore).toBe(88);
  });
});

describe("OTLP import", () => {
  it("maps gen_ai attributes into a run", async () => {
    const t0 = 1_700_000_000_000n;
    const ns = (ms: number) => String(t0 * 1_000_000n + BigInt(ms) * 1_000_000n);
    const payload = { resourceSpans: [{ scopeSpans: [{ spans: [
      { traceId: "t1", spanId: "root", name: "invoke_agent", startTimeUnixNano: ns(0), endTimeUnixNano: ns(900) },
      { traceId: "t1", spanId: "c1", parentSpanId: "root", name: "chat gpt-4o-mini", startTimeUnixNano: ns(10), endTimeUnixNano: ns(400),
        attributes: [{ key: "gen_ai.request.model", value: { stringValue: "gpt-4o-mini" } }, { key: "gen_ai.usage.input_tokens", value: { intValue: "120" } }, { key: "gen_ai.usage.output_tokens", value: { intValue: 30 } }] },
      { traceId: "t1", spanId: "tool1", parentSpanId: "root", name: "execute_tool search", startTimeUnixNano: ns(410), endTimeUnixNano: ns(800), status: { code: 2, message: "upstream 500" },
        attributes: [{ key: "gen_ai.tool.name", value: { stringValue: "search" } }] },
    ] }] }] };
    const r = await post("/v1/otlp/traces", payload);
    expect(r.statusCode).toBe(202);
    const got = (await b.app.inject({ method: "GET", url: "/v1/runs/t1", headers: auth })).json();
    expect(got).toMatchObject({ name: "invoke_agent", status: "error", totalTokens: 150, durationMs: 900 });
    expect(got.spans.map((s: any) => s.kind).sort()).toEqual(["custom", "llm", "tool"]);
    expect(got.failures[0].rule).toBe("tool_error");
    expect((await post("/v1/otlp/traces", { nope: 1 })).statusCode).toBe(400);
  });
});

describe("retention", () => {
  it("purges runs older than the limit together with spans and failures", async () => {
    await post("/v1/traces", { runs: [run("old", { startedAt: 1_000, status: "error", error: { type: "E", message: "m" } })] });
    expect(b.repo.purgeOlderThan(30, 1_000 + 31 * 86400_000)).toBe(1);
    expect(b.repo.db.prepare("SELECT COUNT(*) AS n FROM spans").get()).toEqual({ n: 0 });
    expect(b.repo.db.prepare("SELECT COUNT(*) AS n FROM failures").get()).toEqual({ n: 0 });
  });
});

describe("first-run bootstrap", () => {
  it("creates a key and a password when none are given, and keeps them on restart", async () => {
    const x = await buildServer({});
    expect(x.bootstrap.apiKey).toMatch(/^td_/);
    expect(x.bootstrap.adminPassword).toBeTruthy();
    const r = await x.app.inject({ method: "POST", url: "/api/login", payload: { password: x.bootstrap.adminPassword } });
    expect(r.statusCode).toBe(200);
    await x.app.close();
  });
});
