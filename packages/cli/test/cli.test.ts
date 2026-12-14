import { describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, existsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { main, makeJudge } from "@tapedeck/cli";

const demo = resolve("examples/demo-agent");
const robust = join(demo, "agent.mjs");
const fragile = join(demo, "fragile.mjs");
const cases = join(demo, "cases");

async function cli(args: string[], env: NodeJS.ProcessEnv = {}, fetchImpl?: typeof fetch) {
  const out: string[] = []; const err: string[] = [];
  const code = await main(args, { out: (s) => out.push(s), err: (s) => err.push(s), env, ...(fetchImpl && { fetch: fetchImpl }) });
  return { code, out: out.join("\n"), err: err.join("\n") };
}
const tmp = () => mkdtempSync(join(tmpdir(), "tapedeck-"));

describe("tapedeck run", () => {
  it("passes every case for the careful agent and writes all report files", async () => {
    const dir = tmp();
    const r = await cli(["run", "--agent", robust, "--cases", cases, "--out", dir]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("Reliability score: 100/100");
    for (const f of ["results.json", "junit.xml", "summary.md", "reliability.svg"]) expect(existsSync(join(dir, f))).toBe(true);
    expect(readFileSync(join(dir, "junit.xml"), "utf8")).toContain('failures="0"');
  });

  it("chaos replay: the careful agent survives, the fragile one does not", async () => {
    const good = await cli(["run", "--agent", robust, "--cases", cases, "--chaos", "--out", tmp()]);
    expect(good.code).toBe(0);
    const goodRes = JSON.parse(readFileSync(join(good.out.match(/written to (.*)/)![1]!, "results.json"), "utf8"));
    expect(goodRes.chaos.failed).toBe(0);
    expect(goodRes.score.score).toBe(100);

    const bad = await cli(["run", "--agent", fragile, "--cases", cases, "--chaos", "--out", tmp()]);
    const badRes = JSON.parse(readFileSync(join(bad.out.match(/written to (.*)/)![1]!, "results.json"), "utf8"));
    expect(bad.code).toBe(0); // happy path still passes
    expect(badRes.passed).toBe(4);
    expect(badRes.chaos.failed).toBeGreaterThan(8);
    expect(badRes.score.score).toBeLessThan(80);
    expect(badRes.score.score).toBeLessThan(goodRes.score.score);
    const reasons = badRes.cases.flatMap((c: any) => c.chaos.variants.filter((v: any) => v.verdict === "failed").map((v: any) => v.reason)).join(" ");
    expect(reasons).toContain("TypeError");
    expect(reasons).toContain("TimeoutError");
  });

  it("flags a regression against a baseline and exits 1", async () => {
    const baseDir = tmp();
    await cli(["run", "--agent", robust, "--cases", cases, "--out", baseDir]);
    const broken = join(tmp(), "agent.mjs");
    writeFileSync(broken, `export default async function agent(input, ctx) { return "I do not know."; }`);
    const r = await cli(["run", "--agent", broken, "--cases", cases, "--baseline", join(baseDir, "results.json"), "--out", tmp()]);
    expect(r.code).toBe(1);
    expect(r.err).toContain("REGRESSION");
    expect(r.err).toContain("order-status-shipped");
  });

  it("only new failures break the build when a baseline already failed them", async () => {
    const worse = join(tmp(), "agent.mjs");
    writeFileSync(worse, `export default async function agent() { return "nope"; }`);
    const baseDir = tmp();
    await cli(["run", "--agent", worse, "--cases", cases, "--out", baseDir]);
    const r = await cli(["run", "--agent", worse, "--cases", cases, "--baseline", join(baseDir, "results.json"), "--out", tmp()]);
    expect(r.code).toBe(0);
  });

  it("fails below the required score", async () => {
    const r = await cli(["run", "--agent", fragile, "--cases", cases, "--chaos", "--fail-under", "95", "--out", tmp()]);
    expect(r.code).toBe(1);
    expect(r.err).toContain("below the required 95");
  });

  it("reports CASSETTE_MISS when the agent behaves differently than recorded", async () => {
    const other = join(tmp(), "agent.mjs");
    writeFileSync(other, `export default async function agent(input, ctx) { return await ctx.tool("brand_new_tool", {}, async () => 1); }`);
    const r = await cli(["run", "--agent", other, "--cases", join(cases, "order-status-shipped.json"), "--out", tmp()]);
    expect(r.code).toBe(1);
    expect(r.out).toContain("CASSETTE_MISS");
  });

  it("stops an agent that hangs", async () => {
    const hang = join(tmp(), "agent.mjs");
    writeFileSync(hang, `export default async function agent() { await new Promise(() => {}); }`);
    const r = await cli(["run", "--agent", hang, "--cases", join(cases, "small-talk.json"), "--timeout", "100", "--repeat", "1", "--out", tmp()]);
    expect(r.code).toBe(1);
    expect(r.out).toContain("AgentTimeout");
  });

  it("measures instability across repeats", async () => {
    const flaky = join(tmp(), "agent.mjs");
    writeFileSync(flaky, `let n = 0; export default async function agent() { n++; return n % 2 ? "help is here" : "help"; }`);
    const dir = tmp();
    await cli(["run", "--agent", flaky, "--cases", join(cases, "small-talk.json"), "--repeat", "4", "--out", dir]);
    const res = JSON.parse(readFileSync(join(dir, "results.json"), "utf8"));
    expect(res.cases[0].stable).toBe(false);
    expect(res.score.score).toBeLessThan(100);
  });

  it("sends the result to the server when configured", async () => {
    const calls: any[] = [];
    const f = (async (u: any, init: any) => { calls.push({ u: String(u), body: JSON.parse(init.body), h: init.headers }); return new Response("{}", { status: 201 }); }) as any;
    const r = await cli(["run", "--agent", robust, "--cases", cases, "--out", tmp()], { TAPEDECK_ENDPOINT: "http://srv", TAPEDECK_API_KEY: "k", GITHUB_SHA: "abc" }, f);
    expect(r.code).toBe(0);
    expect(calls[0].u).toBe("http://srv/v1/suite-runs");
    expect(calls[0].body).toMatchObject({ score: 100, commitSha: "abc" });
    expect(calls[0].h.authorization).toBe("Bearer k");
  });
});

describe("usage errors exit with 2", () => {
  it("handles missing flags, files and bad numbers", async () => {
    expect((await cli(["run"])).code).toBe(2);
    expect((await cli(["run", "--agent", "nope.mjs", "--cases", cases])).code).toBe(2);
    expect((await cli(["run", "--agent", robust, "--cases", cases, "--repeat", "abc"])).code).toBe(2);
    expect((await cli(["bogus"])).code).toBe(2);
    expect((await cli([])).code).toBe(2);
    expect((await cli(["--help"])).code).toBe(0);
  });
  it("rejects invalid case files with a clear message", async () => {
    const dir = tmp();
    writeFileSync(join(dir, "bad.json"), JSON.stringify({ id: "x", title: "bad", cassette: [], assertions: [{ type: "nope" }] }));
    const r = await cli(["run", "--agent", robust, "--cases", dir]);
    expect(r.code).toBe(2);
    expect(r.err).toContain("invalid case");
  });
});

describe("init, pull, badge", () => {
  it("scaffolds a runnable project", async () => {
    const dir = join(tmp(), "td");
    expect((await cli(["init", "--dir", dir])).code).toBe(0);
    const r = await cli(["run", "--agent", join(dir, "agent.mjs"), "--cases", join(dir, "cases"), "--chaos", "--out", tmp()]);
    expect(r.code).toBe(0);
  });
  it("pulls cases from a server into files that can be run", async () => {
    const dir = tmp();
    const f = (async () => new Response(JSON.stringify({ cases: [{ id: "abcdef123456", title: "My Case!", input: { message: "hello" }, cassette: [], assertions: [{ type: "contains", value: "help" }], createdAt: 1 }] }))) as any;
    const r = await cli(["pull", "--out", dir, "--endpoint", "http://srv", "--key", "k"], {}, f);
    expect(r.code).toBe(0);
    const run = await cli(["run", "--agent", robust, "--cases", dir, "--out", tmp()]);
    expect(run.code).toBe(0);
    expect((await cli(["pull", "--out", dir])).code).toBe(2);
  });
  it("writes a badge from results", async () => {
    const dir = tmp();
    await cli(["run", "--agent", robust, "--cases", cases, "--out", dir]);
    const svg = join(dir, "b.svg");
    expect((await cli(["badge", "--from", join(dir, "results.json"), "--out", svg])).code).toBe(0);
    expect(readFileSync(svg, "utf8")).toContain("100/100");
  });
});

describe("judge", () => {
  it("is off without configuration and parses answers when on", async () => {
    expect(makeJudge({})).toBeUndefined();
    const f = (async () => new Response(JSON.stringify({ choices: [{ message: { content: 'Sure: {"pass": true, "reason": "polite"}' } }] }))) as any;
    const j = makeJudge({ TAPEDECK_JUDGE_URL: "http://llm/v1", TAPEDECK_JUDGE_MODEL: "m" }, f)!;
    expect(await j("be polite", "in", "out")).toEqual({ pass: true, reason: "polite" });
  });
  it("is used for judge assertions in a run", async () => {
    const dir = tmp();
    writeFileSync(join(dir, "c.json"), JSON.stringify({ id: "j", title: "judged", input: {}, cassette: [], assertions: [{ type: "judge", criteria: "must be friendly" }] }));
    const agent = join(tmp(), "a.mjs");
    writeFileSync(agent, `export default async () => "go away";`);
    const f = (async () => new Response(JSON.stringify({ choices: [{ message: { content: '{"pass": false, "reason": "rude"}' } }] }))) as any;
    const r = await cli(["run", "--agent", agent, "--cases", dir, "--repeat", "1", "--out", tmp()], { TAPEDECK_JUDGE_URL: "http://llm/v1", TAPEDECK_JUDGE_MODEL: "m" }, f);
    expect(r.code).toBe(1);
    expect(r.out).toContain("judge: rude");
  });
});
