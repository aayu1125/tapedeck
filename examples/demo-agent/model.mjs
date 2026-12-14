// A tiny rule-based "model" so the demo runs offline, with no API key. Swap in a real model call in your own agent.
export async function fakeModel(task, text) {
  const t = String(text).toLowerCase();
  let out;
  if (task === "classify") out = /refund|money back|return/.test(t) ? "refund" : /order|track|where|ship/.test(t) ? "order_status" : "other";
  else out = String(text);
  return { text: out, usage: { inputTokens: Math.ceil(String(text).length / 4) + 12, outputTokens: Math.ceil(out.length / 4) + 2 } };
}
