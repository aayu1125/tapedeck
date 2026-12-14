import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { buildServer } from "@tapedeck/server";
import { Tapedeck } from "@tapedeck/sdk";
import { main } from "@tapedeck/cli";

const KEY = "e2e-key-123456";
let app: Awaited<ReturnType<typeof buildServer>>["app"];
let base = "";
const auth = { authorization: `Bearer ${KEY}`, "content-type": "application/json" };

beforeAll(async () => {
  const built = await buildServer({ apiKey: KEY, adminPassword: "pw-e2e-pw-e2e" });
  app = built.app;
  await app.listen({ port: 0, host: "127.0.0.1" });
  base = `http://127.0.0.1:${(app.server.address() as { port: number }).port}`;
});
afterAll(async () => { await app.close(); });

async function cli(args: string[], env: NodeJS.ProcessEnv = {}) {
  const out: string[] = [];
  const code = await main(args, { out: (s) => out.push(s), err: (s) => out.push(s), env });
  return { code, out: out.join("\n") };
}

describe("whole flow: SDK -> server -> test case -> CLI", () => {
  it("records a failing run, saves it as a case, pulls it and replays it", async () => {
    const td = new Tapedeck({ endpoint: base, apiKey: KEY, flushIntervalMs: 50 });
    await td.run("support-agent", { input: { message: "where is my order A1001?", orderId: "A1001" } }, async (ctx) => {
      const order = await ctx.tool("lookup_order", { id: "A1001" }, async () => ({ status: "shipped", eta: "Friday" }));
      return `Your order A1001 is ${(order as { status: string }).status} and should arrive by ${(order as { eta: string }).eta}.`;
    });
    await td.shutdown();
    expect(td.stats.sent).toBe(1);

    const runs = (await (await fetch(`${base}/v1/runs`, { headers: auth })).json()) as { total: number; runs: Array<{ id: string }> };
    expect(runs.total).toBe(1);

    const created = await fetch(`${base}/v1/cases`, {
      method: "POST", headers: auth,
      body: JSON.stringify({ runId: runs.runs[0]!.id, title: "Shipped order", assertions: [{ type: "contains", value: "shipped" }] }),
    });
    expect(created.status).toBe(201);

    const dir = mkdtempSync(join(tmpdir(), "tapedeck-e2e-"));
    const env = { TAPEDECK_ENDPOINT: base, TAPEDECK_API_KEY: KEY };
    const pull = await cli(["pull", "--out", dir], env);
    expect(pull.code).toBe(0);
    expect(readdirSync(dir)).toHaveLength(1);

    const run = await cli(["run", "--agent", resolve("examples/demo-agent/agent.mjs"), "--cases", dir, "--chaos", "--out", join(dir, "out")], env);
    expect(run.out).toContain("Result sent to the Tapedeck server");

    const suites = (await (await fetch(`${base}/v1/suite-runs`, { headers: auth })).json()) as { suiteRuns: Array<{ score: number }> };
    expect(suites.suiteRuns).toHaveLength(1);
  }, 30_000);

  it("rejects unauthenticated reads", async () => {
    expect((await fetch(`${base}/v1/runs`)).status).toBe(401);
  });
});
