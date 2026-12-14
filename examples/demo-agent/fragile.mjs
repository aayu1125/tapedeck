// The same agent, written without defences. It works on the happy path and breaks when a tool misbehaves.
import { fakeModel } from "./model.mjs";

export default async function agent(input, ctx) {
  const { text: intent } = await ctx.llm("classify", { model: "demo-model", input: input.message }, () => fakeModel("classify", input.message));
  if (intent === "other") return "Hi! I can help with order status and refunds. What do you need?";

  const order = await ctx.tool("lookup_order", { id: input.orderId }, async () => { throw new Error("connect your real order API here"); });
  if (intent === "order_status") {
    return `Your order ${input.orderId} is ${order.status.toLowerCase()}${order.eta ? ` and should arrive by ${order.eta}` : ""}.`;
  }

  const policy = await ctx.tool("get_policy", { topic: "refund" }, async () => { throw new Error("connect your real policy API here"); });
  if (order.status !== "delivered" || order.deliveredDaysAgo > policy.windowDays) {
    return `Order ${input.orderId} is not eligible for a refund. Refunds are possible within ${policy.windowDays} days of delivery.`;
  }
  const ticket = await ctx.tool("create_refund_ticket", { orderId: input.orderId }, async () => { throw new Error("connect your real ticket API here"); });
  return `Done. Refund ticket ${ticket.ticket} is open for order ${input.orderId}.`;
}
