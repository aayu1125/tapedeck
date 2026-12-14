// Sends realistic sample runs to a Tapedeck server using the real SDK.
import { Tapedeck } from "@tapedeck/sdk";
import { fakeModel } from "../examples/demo-agent/model.mjs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ORDERS = {
  A1001: { status: "shipped", eta: "Friday" },
  A1002: { status: "delivered", deliveredDaysAgo: 3 },
  A1003: { status: "delivered", deliveredDaysAgo: 45 },
};

export async function seed({ endpoint, apiKey, runs = 40 }) {
  const td = new Tapedeck({ endpoint, apiKey, flushIntervalMs: 200 });
  const ids = Object.keys(ORDERS);
  for (let i = 0; i < runs; i++) {
    const orderId = ids[i % ids.length];
    const message = i % 7 === 3 ? "hello there" : i % 2 ? `where is my order ${orderId}?` : `I want a refund for ${orderId}, email me at buyer${i}@example.com`;
    const flaky = i % 6 === 1 ? "timeout" : i % 13 === 5 ? "loop" : i % 17 === 8 ? "empty" : null;
    try {
      await td.run("support-agent", { input: { message, orderId }, tags: ["demo"] }, async (ctx) => {
        const { text: intent } = await ctx.llm("classify", { model: "gpt-4o-mini", input: message }, () => fakeModel("classify", message));
        if (intent === "other") return "Hi! I can help with order status and refunds.";
        if (flaky === "loop") {
          let r;
          for (let k = 0; k < 4; k++) r = await ctx.tool("lookup_order", { id: orderId }, async () => ({ status: "pending" }));
          return r.status;
        }
        const order = await ctx.tool("lookup_order", { id: orderId }, async () => {
          await sleep(15 + (i % 5) * 6);
          if (flaky === "timeout") { await sleep(120); throw new Error("ETIMEDOUT: order service did not answer"); }
          return ORDERS[orderId];
        });
        if (flaky === "empty") return "";
        const reply = await ctx.llm("write_reply", { model: "gpt-4o-mini", input: JSON.stringify(order) }, () => fakeModel("reply", JSON.stringify(order)));
        void reply; return `Order ${orderId} is ${order.status}.`;
      });
    } catch { /* the failure is recorded; the demo keeps going */ }
    await sleep(4);
  }
  await td.shutdown();
  return td.stats;
}
