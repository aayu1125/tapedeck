import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { stableStringify, type CassetteEntry, type Span, type SpanKind } from "@tapedeck/core";

export interface Ctx {
  /** Call a model. The result may include `usage` so tokens and cost are recorded. */
  llm<T>(name: string, opts: { model?: string; input?: unknown }, fn: () => Promise<T>): Promise<T>;
  /** Call a tool. In replay mode `fn` is NOT called; the recorded result is returned. */
  tool<T>(name: string, args: unknown, fn: () => Promise<T>): Promise<T>;
  /** Group work under a named step. */
  span<T>(name: string, kind: SpanKind, fn: () => Promise<T>): Promise<T>;
}

export class CassetteMiss extends Error {
  override name = "CassetteMiss";
  constructor(message: string) {
    super(message);
  }
}

export interface ReplayOptions {
  cassette: CassetteEntry[];
  /** Require arguments to match the recording (default true). */
  strictArgs?: boolean;
  sleep?: (ms: number) => Promise<void>;
}

export interface ContextOptions {
  replay?: ReplayOptions;
  now?: () => number;
}

interface Usage {
  tokensIn?: number;
  tokensOut?: number;
}

/** Read token usage from the common result shapes. */
export function extractUsage(result: unknown): Usage {
  if (typeof result !== "object" || result === null) return {};
  const u = (result as Record<string, unknown>)["usage"] as Record<string, unknown> | undefined;
  if (!u || typeof u !== "object") return {};
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.round(v) : undefined);
  const tokensIn = num(u["inputTokens"]) ?? num(u["prompt_tokens"]) ?? num(u["input_tokens"]) ?? num(u["promptTokenCount"]);
  const tokensOut = num(u["outputTokens"]) ?? num(u["completion_tokens"]) ?? num(u["output_tokens"]) ?? num(u["candidatesTokenCount"]);
  return { ...(tokensIn !== undefined && { tokensIn }), ...(tokensOut !== undefined && { tokensOut }) };
}

function errorInfo(e: unknown): { type: string; message: string } {
  if (e instanceof Error) return { type: e.name || "Error", message: e.message.slice(0, 5000) };
  return { type: "Error", message: String(e).slice(0, 5000) };
}

/** One context per agent run. Records every step. Serves tools from a cassette when replaying. */
export class RunContext implements Ctx {
  readonly spans: Span[] = [];
  private readonly als = new AsyncLocalStorage<string | null>();
  private readonly used = new Set<number>();
  private readonly now: () => number;

  constructor(private readonly opts: ContextOptions = {}) {
    this.now = opts.now ?? Date.now;
  }

  private async record<T>(kind: SpanKind, name: string, input: unknown, extra: Partial<Span>, fn: () => Promise<T>, after?: (r: T, s: Span) => void): Promise<T> {
    const id = randomUUID();
    const parentId = this.als.getStore() ?? null;
    const startedAt = this.now();
    const span: Span = { id, parentId, kind, name, startedAt, endedAt: startedAt, status: "ok", input, ...extra };
    this.spans.push(span);
    try {
      const result = await this.als.run(id, fn);
      span.output = result;
      after?.(result, span);
      return result;
    } catch (e) {
      span.status = "error";
      span.error = errorInfo(e);
      throw e;
    } finally {
      span.endedAt = Math.max(this.now(), startedAt);
    }
  }

  llm<T>(name: string, opts: { model?: string; input?: unknown }, fn: () => Promise<T>): Promise<T> {
    return this.record("llm", name, opts.input, { ...(opts.model && { model: opts.model }) }, fn, (r, s) => {
      Object.assign(s, extractUsage(r));
    });
  }

  span<T>(name: string, kind: SpanKind, fn: () => Promise<T>): Promise<T> {
    return this.record(kind, name, undefined, {}, fn);
  }

  tool<T>(name: string, args: unknown, fn: () => Promise<T>): Promise<T> {
    const replay = this.opts.replay;
    if (!replay) return this.record("tool", name, args, {}, fn);
    return this.record("tool", name, args, { attrs: { replayed: true } }, async () => {
      const strict = replay.strictArgs ?? true;
      const wanted = stableStringify(args ?? null);
      const idx = replay.cassette.findIndex(
        (e, i) => !this.used.has(i) && e.name === name && (!strict || stableStringify(e.args ?? null) === wanted),
      );
      if (idx === -1) {
        throw new CassetteMiss(`no recorded result for tool "${name}" with these arguments (the agent behaves differently than when it was recorded)`);
      }
      this.used.add(idx);
      const entry = replay.cassette[idx]!;
      if (entry.delayMs) await (replay.sleep ?? ((ms) => new Promise<void>((r) => setTimeout(r, ms))))(entry.delayMs);
      if (entry.error) {
        const err = new Error(entry.error.message);
        err.name = entry.error.type;
        throw err;
      }
      return structuredClone(entry.result) as T;
    });
  }
}

/** The cassette that records what tools returned in a finished run, in call order. */
export function cassetteFromSpans(spans: Span[]): CassetteEntry[] {
  return [...spans]
    .filter((s) => s.kind === "tool")
    .sort((a, b) => a.startedAt - b.startedAt)
    .map((s) => ({
      name: s.name,
      args: s.input ?? null,
      ...(s.status === "error" ? { error: s.error ?? { type: "Error", message: "tool failed" } } : { result: s.output ?? null }),
    }));
}
