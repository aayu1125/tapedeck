import { z } from "zod";
import type { Run, Span } from "@tapedeck/core";

const AnyValue = z.object({
  stringValue: z.string().optional(),
  intValue: z.union([z.string(), z.number()]).optional(),
  doubleValue: z.number().optional(),
  boolValue: z.boolean().optional(),
}).passthrough();

const OtlpSpan = z.object({
  traceId: z.string(),
  spanId: z.string(),
  parentSpanId: z.string().optional(),
  name: z.string(),
  startTimeUnixNano: z.union([z.string(), z.number()]),
  endTimeUnixNano: z.union([z.string(), z.number()]),
  attributes: z.array(z.object({ key: z.string(), value: AnyValue })).optional(),
  status: z.object({ code: z.number().optional(), message: z.string().optional() }).optional(),
});

export const OtlpSchema = z.object({
  resourceSpans: z.array(z.object({
    scopeSpans: z.array(z.object({ spans: z.array(OtlpSpan).max(5000) })).max(100),
  })).max(100),
});

const ms = (n: string | number) => Math.floor(Number(BigInt(String(n).split(".")[0]!)) / 1e6);

function attr(a: z.infer<typeof OtlpSpan>["attributes"]): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {};
  for (const { key, value } of a ?? []) {
    const v = value.stringValue ?? (value.intValue !== undefined ? Number(value.intValue) : undefined) ?? value.doubleValue ?? value.boolValue;
    if (v !== undefined) out[key] = v;
  }
  return out;
}

/** Map OTLP/HTTP JSON (with gen_ai.* attributes) into Tapedeck runs. One trace becomes one run. */
export function otlpToRuns(payload: z.infer<typeof OtlpSchema>): Run[] {
  const byTrace = new Map<string, z.infer<typeof OtlpSpan>[]>();
  for (const rs of payload.resourceSpans) for (const ss of rs.scopeSpans) for (const s of ss.spans) {
    const list = byTrace.get(s.traceId) ?? [];
    list.push(s);
    byTrace.set(s.traceId, list);
  }
  const runs: Run[] = [];
  for (const [traceId, list] of byTrace) {
    const spans: Span[] = list.map((s) => {
      const a = attr(s.attributes);
      const isLlm = Object.keys(a).some((k) => k.startsWith("gen_ai.") && !k.startsWith("gen_ai.tool"));
      const isTool = "gen_ai.tool.name" in a || /^(execute_)?tool/i.test(s.name);
      const kind = isTool ? "tool" : isLlm ? "llm" : "custom";
      const tokensIn = a["gen_ai.usage.input_tokens"] ?? a["gen_ai.usage.prompt_tokens"];
      const tokensOut = a["gen_ai.usage.output_tokens"] ?? a["gen_ai.usage.completion_tokens"];
      const model = a["gen_ai.request.model"] ?? a["gen_ai.response.model"];
      const failed = s.status?.code === 2;
      const start = ms(s.startTimeUnixNano);
      return {
        id: s.spanId, parentId: s.parentSpanId || null, kind, name: s.name.slice(0, 200), startedAt: start, endedAt: Math.max(start, ms(s.endTimeUnixNano)),
        status: failed ? "error" : "ok",
        ...(failed && { error: { type: "SpanError", message: s.status?.message ?? "span failed" } }),
        ...(typeof model === "string" && { model }),
        ...(typeof tokensIn === "number" && { tokensIn }),
        ...(typeof tokensOut === "number" && { tokensOut }),
        attrs: a,
      } as Span;
    });
    const ids = new Set(spans.map((s) => s.id));
    const root = spans.find((s) => !s.parentId || !ids.has(s.parentId)) ?? spans[0]!;
    runs.push({
      id: traceId, name: root.name, startedAt: Math.min(...spans.map((s) => s.startedAt)), endedAt: Math.max(...spans.map((s) => s.endedAt)),
      status: spans.some((s) => s.status === "error") ? "error" : "ok", tags: ["otlp"], spans,
      ...(spans.some((s) => s.status === "error") && { error: spans.find((s) => s.error)!.error! }),
    });
  }
  return runs;
}
