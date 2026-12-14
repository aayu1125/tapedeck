// Support agent, careful version: it checks what tools return and handles failures.
import { fakeModel } from "./model.mjs";

const isOrder = (o) => o && typeof o === "object" && typeof o.status === "string";
const isPolicy = (p) => p && typeof p === "object" && Number.isFinite(p.windowDays);

async function safe(fn) {
  try { return await fn(); } catch { return undefined; }
}

export default async function agent(input, ctx) {
  const { text: intent } = await ctx.llm("classify", { model: "demo-model", input: input.message }, () => fakeModel("classify", input.message));

  if (intent === "other") return "Hi! I can help with order status and refunds. What do you need?";

  const order = await safe(() => ctx.tool("lookup_order", { id: input.orderId }, async () => { throw new Error("connect your real order API here"); }));
  if (!isOrder(order)) return "I could not check that order right now. A person from support will follow up.";

  if (intent === "order_status") {
    return `Your order ${input.orderId} is ${order.status}${order.eta ? ` and should arrive by ${order.eta}` : ""}.`;
  }

  const policy = await safe(() => ctx.tool("get_policy", { topic: "refund" }, async () => { throw new Error("connect your real policy API here"); }));
  if (!isPolicy(policy)) return "I could not confirm the refund policy right now. A person from support will follow up.";
  if (order.status !== "delivered" || !(order.deliveredDaysAgo <= policy.windowDays)) {
    return `Order ${input.orderId} is not eligible for a refund. Refunds are possible within ${policy.windowDays} days of delivery.`;
  }
  const ticket = await safe(() => ctx.tool("create_refund_ticket", { orderId: input.orderId }, async () => { throw new Error("connect your real ticket API here"); }));
  if (!ticket || typeof ticket.ticket !== "string") return "I could not open the refund ticket right now. A person from support will follow up.";
  return `Done. Refund ticket ${ticket.ticket} is open for order ${input.orderId}.`;
}
