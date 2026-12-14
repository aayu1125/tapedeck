// Measures how fast the server can ingest spans on this machine. Numbers are printed, not promised.
import { randomUUID } from "node:crypto";
import { mkdtempSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer } from "@tapedeck/server";

const TOTAL_RUNS = Number(process.env.RUNS ?? 20000);
const SPANS_PER_RUN = 6;
const BATCH = 50;
const CONCURRENCY = 8;
const key = "load-key-" + randomUUID().slice(0, 8);
const dbPath = join(mkdtempSync(join(tmpdir(), "tapedeck-load-")), "load.db");
const { app } = await buildServer({ dbPath, apiKey: key, adminPassword: "load-password-123" });
await app.listen({ port: 0, host: "127.0.0.1" });
const url = `http://127.0.0.1:${app.server.address().port}/v1/traces`;

const mkRun = () => {
  const t = Date.now();
  const id = randomUUID();
  const spans = Array.from({ length: SPANS_PER_RUN }, (_, i) => ({
    id: `${i}`, parentId: i ? "0" : null, kind: i % 2 ? "tool" : "llm", name: i % 2 ? "lookup_order" : "classify",
    startedAt: t + i, endedAt: t + i + 5, status: "ok", input: { q: "where is my order" }, output: { status: "shipped" }, cost: 0,
  }));
  return { id, name: "support-agent", startedAt: t, endedAt: t + 40, status: "ok", input: { message: "hi" }, output: "ok", tags: [], spans };
};

let sentRuns = 0, failures = 0;
const lat = [];
async function worker() {
  while (sentRuns < TOTAL_RUNS) {
    const n = Math.min(BATCH, TOTAL_RUNS - sentRuns);
    sentRuns += n;
    const body = JSON.stringify({ runs: Array.from({ length: n }, mkRun) });
    const t0 = performance.now();
    const r = await fetch(url, { method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body });
    lat.push(performance.now() - t0);
    if (!r.ok) failures++;
    await r.arrayBuffer();
  }
}
const t0 = performance.now();
await Promise.all(Array.from({ length: CONCURRENCY }, worker));
const secs = (performance.now() - t0) / 1000;
lat.sort((a, b) => a - b);
const pct = (p) => lat[Math.min(lat.length - 1, Math.floor(lat.length * p))].toFixed(0);

const q0 = performance.now();
const rr = await fetch(`http://127.0.0.1:${app.server.address().port}/v1/runs?limit=50`, { headers: { authorization: `Bearer ${key}` } });
const listed = await rr.json();
const queryMs = performance.now() - q0;
await app.close();

const spans = TOTAL_RUNS * SPANS_PER_RUN;
console.log(JSON.stringify({
  node: process.version, runs: TOTAL_RUNS, spans, seconds: +secs.toFixed(2),
  spansPerSecond: Math.round(spans / secs), runsPerSecond: Math.round(TOTAL_RUNS / secs),
  batchLatencyMs: { p50: +pct(0.5), p95: +pct(0.95), p99: +pct(0.99) },
  failedRequests: failures, listRunsMsAtScale: +queryMs.toFixed(1), totalInDb: listed.total, dbSizeMB: +(statSync(dbPath).size / 1e6).toFixed(1),
}, null, 2));
if (failures) process.exit(1);
