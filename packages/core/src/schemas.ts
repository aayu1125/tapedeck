import { z } from "zod";

export const SpanKind = z.enum(["llm", "tool", "retrieval", "agent", "custom"]);
export type SpanKind = z.infer<typeof SpanKind>;

const ErrorInfo = z.object({ type: z.string().max(200), message: z.string().max(5000) });
export type ErrorInfo = z.infer<typeof ErrorInfo>;

export const SpanSchema = z.object({
  id: z.string().min(1).max(64),
  parentId: z.string().max(64).nullable().default(null),
  kind: SpanKind,
  name: z.string().min(1).max(200),
  startedAt: z.number().int().nonnegative(),
  endedAt: z.number().int().nonnegative(),
  status: z.enum(["ok", "error"]),
  input: z.unknown().optional(),
  output: z.unknown().optional(),
  error: ErrorInfo.optional(),
  model: z.string().max(200).optional(),
  tokensIn: z.number().int().nonnegative().optional(),
  tokensOut: z.number().int().nonnegative().optional(),
  attrs: z.record(z.string(), z.unknown()).optional(),
});
export type Span = z.infer<typeof SpanSchema>;

export const RunSchema = z.object({
  id: z.string().min(1).max(64),
  name: z.string().min(1).max(200),
  startedAt: z.number().int().nonnegative(),
  endedAt: z.number().int().nonnegative(),
  status: z.enum(["ok", "error"]),
  input: z.unknown().optional(),
  output: z.unknown().optional(),
  error: ErrorInfo.optional(),
  tags: z.array(z.string().max(60)).max(20).default([]),
  spans: z.array(SpanSchema).max(5000),
});
export type Run = z.infer<typeof RunSchema>;

export const MAX_SPANS_PER_BATCH = 20000;

export const TraceBatchSchema = z
  .object({ runs: z.array(RunSchema).min(1).max(500) })
  .refine((b) => b.runs.reduce((n, r) => n + r.spans.length, 0) <= MAX_SPANS_PER_BATCH, {
    message: `a batch may hold at most ${MAX_SPANS_PER_BATCH} spans`,
  });
export type TraceBatch = z.infer<typeof TraceBatchSchema>;

export const CassetteEntrySchema = z.object({
  name: z.string().min(1).max(200),
  args: z.unknown().optional(),
  result: z.unknown().optional(),
  error: ErrorInfo.optional(),
  delayMs: z.number().int().nonnegative().max(60000).optional(),
});
export type CassetteEntry = z.infer<typeof CassetteEntrySchema>;

export const AssertionSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("contains"), value: z.string().min(1).max(2000) }),
  z.object({ type: z.literal("not_contains"), value: z.string().min(1).max(2000) }),
  z.object({ type: z.literal("regex"), pattern: z.string().min(1).max(500) }),
  z.object({ type: z.literal("is_json") }),
  z.object({ type: z.literal("json_has_keys"), keys: z.array(z.string().max(100)).min(1).max(50) }),
  z.object({ type: z.literal("tool_called"), name: z.string().min(1).max(200) }),
  z.object({ type: z.literal("tool_not_called"), name: z.string().min(1).max(200) }),
  z.object({ type: z.literal("max_steps"), value: z.number().int().positive().max(1000) }),
  z.object({ type: z.literal("max_cost_usd"), value: z.number().nonnegative() }),
  z.object({ type: z.literal("max_latency_ms"), value: z.number().positive() }),
  z.object({ type: z.literal("judge"), criteria: z.string().min(1).max(2000) }),
]);
export type Assertion = z.infer<typeof AssertionSchema>;

export const CaseSchema = z.object({
  id: z.string().min(1).max(64),
  title: z.string().min(1).max(200),
  input: z.unknown().optional(),
  cassette: z.array(CassetteEntrySchema).max(500),
  assertions: z.array(AssertionSchema).max(50).default([]),
  sourceRunId: z.string().max(64).optional(),
});
export type Case = z.infer<typeof CaseSchema>;

export type FailureRule = "error" | "tool_error" | "loop" | "budget" | "empty_output";
