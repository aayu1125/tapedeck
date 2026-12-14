import { randomUUID } from "node:crypto";
import { redactDeep, redactString, type Run, type Span } from "@tapedeck/core";
import { RunContext, type Ctx } from "./context.js";

export interface TapedeckOptions {
  /** Server address, for example http://localhost:4318 */
  endpoint?: string;
  apiKey?: string;
  /** Set false to run agents normally without sending anything. */
  enabled?: boolean;
  /** Redact emails, keys and card numbers before sending (default true). */
  redact?: boolean;
  flushIntervalMs?: number;
  maxBatchRuns?: number;
  maxQueue?: number;
  fetch?: typeof fetch;
}

export interface RunMeta {
  input?: unknown;
  tags?: string[];
}

export interface ClientStats {
  queued: number;
  sent: number;
  dropped: number;
  failedRequests: number;
}

/** Records agent runs and sends them to a Tapedeck server. Never throws into the host agent. */
export class Tapedeck {
  private queue: Run[] = [];
  private timer: NodeJS.Timeout | undefined;
  private inflight: Promise<void> = Promise.resolve();
  private readonly o: Required<Pick<TapedeckOptions, "enabled" | "redact" | "flushIntervalMs" | "maxBatchRuns" | "maxQueue">> & TapedeckOptions;
  private sent = 0;
  private dropped = 0;
  private failedRequests = 0;

  constructor(options: TapedeckOptions = {}) {
    this.o = { enabled: true, redact: true, flushIntervalMs: 1000, maxBatchRuns: 100, maxQueue: 1000, ...options };
    if (this.active) {
      this.timer = setInterval(() => void this.flush(), this.o.flushIntervalMs);
      this.timer.unref();
    }
  }

  private get active(): boolean {
    return this.o.enabled && Boolean(this.o.endpoint) && Boolean(this.o.apiKey);
  }

  get stats(): ClientStats {
    return { queued: this.queue.length, sent: this.sent, dropped: this.dropped, failedRequests: this.failedRequests };
  }

  async run<T>(name: string, meta: RunMeta, fn: (ctx: Ctx) => Promise<T>): Promise<T> {
    const ctx = new RunContext();
    const startedAt = Date.now();
    let output: unknown;
    let error: { type: string; message: string } | undefined;
    try {
      output = await fn(ctx);
      return output as T;
    } catch (e) {
      error = e instanceof Error ? { type: e.name || "Error", message: e.message } : { type: "Error", message: String(e) };
      throw e;
    } finally {
      try {
        this.enqueue({
          id: randomUUID(),
          name,
          startedAt,
          endedAt: Math.max(Date.now(), startedAt),
          status: error ? "error" : "ok",
          input: meta.input,
          output,
          ...(error && { error }),
          tags: meta.tags ?? [],
          spans: ctx.spans,
        });
      } catch {
        this.dropped++;
      }
    }
  }

  private clean(run: Run): Run {
    if (!this.o.redact) return run;
    const spans: Span[] = run.spans.map((s) => ({
      ...s,
      input: redactDeep(s.input),
      output: redactDeep(s.output),
      ...(s.error && { error: { type: s.error.type, message: redactString(s.error.message) } }),
      ...(s.attrs && { attrs: redactDeep(s.attrs) as Record<string, unknown> }),
    }));
    return {
      ...run,
      input: redactDeep(run.input),
      output: redactDeep(run.output),
      ...(run.error && { error: { type: run.error.type, message: redactString(run.error.message) } }),
      spans,
    };
  }

  private enqueue(run: Run): void {
    if (!this.active) return;
    this.queue.push(this.clean(JSON.parse(JSON.stringify(run)) as Run));
    while (this.queue.length > this.o.maxQueue) {
      this.queue.shift();
      this.dropped++;
    }
    if (this.queue.length >= this.o.maxBatchRuns) void this.flush();
  }

  /** Send everything queued now. Resolves when sending is finished. */
  flush(): Promise<void> {
    this.inflight = this.inflight.then(() => this.send());
    return this.inflight;
  }

  private async send(): Promise<void> {
    while (this.queue.length > 0) {
      const batch = this.queue.splice(0, this.o.maxBatchRuns);
      try {
        const res = await (this.o.fetch ?? fetch)(`${this.o.endpoint!.replace(/\/$/, "")}/v1/traces`, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${this.o.apiKey}` },
          body: JSON.stringify({ runs: batch }),
          signal: AbortSignal.timeout(5000),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        this.sent += batch.length;
      } catch {
        this.failedRequests++;
        this.dropped += batch.length;
        return;
      }
    }
  }

  async shutdown(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    await this.flush();
  }
}

export function tapedeck(options?: TapedeckOptions): Tapedeck {
  return new Tapedeck(options);
}
