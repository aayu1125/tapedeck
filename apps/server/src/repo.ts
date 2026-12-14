import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { randomUUID } from "node:crypto";
import {
  computeCost, detectFailures, type Case, type CassetteEntry, type Run, type PriceTable, type Assertion, DEFAULT_PRICES,
} from "@tapedeck/core";
import { cassetteFromSpansLocal } from "./cassette.js";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, key_hash TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS runs (
  id TEXT PRIMARY KEY, project_id TEXT NOT NULL, name TEXT NOT NULL, started_at INTEGER NOT NULL, ended_at INTEGER NOT NULL,
  status TEXT NOT NULL, input TEXT, output TEXT, error TEXT, tags TEXT NOT NULL DEFAULT '[]',
  total_tokens INTEGER NOT NULL DEFAULT 0, total_cost REAL NOT NULL DEFAULT 0, span_count INTEGER NOT NULL DEFAULT 0, failed INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS runs_project_started ON runs(project_id, started_at DESC);
CREATE TABLE IF NOT EXISTS spans (
  id TEXT NOT NULL, run_id TEXT NOT NULL, parent_id TEXT, kind TEXT NOT NULL, name TEXT NOT NULL, started_at INTEGER NOT NULL, ended_at INTEGER NOT NULL,
  status TEXT NOT NULL, input TEXT, output TEXT, error_type TEXT, error_message TEXT, model TEXT, tokens_in INTEGER, tokens_out INTEGER, cost REAL, attrs TEXT,
  PRIMARY KEY (run_id, id)
);
CREATE TABLE IF NOT EXISTS failures (
  id INTEGER PRIMARY KEY AUTOINCREMENT, run_id TEXT NOT NULL, project_id TEXT NOT NULL, rule TEXT NOT NULL, span_id TEXT,
  fingerprint TEXT NOT NULL, detail TEXT NOT NULL, created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS failures_fp ON failures(project_id, fingerprint);
CREATE INDEX IF NOT EXISTS failures_run ON failures(run_id);
CREATE TABLE IF NOT EXISTS cases (
  id TEXT PRIMARY KEY, project_id TEXT NOT NULL, title TEXT NOT NULL, source_run_id TEXT, input TEXT, cassette TEXT NOT NULL, assertions TEXT NOT NULL, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS suite_runs (
  id TEXT PRIMARY KEY, project_id TEXT NOT NULL, created_at INTEGER NOT NULL, commit_sha TEXT, label TEXT, score INTEGER NOT NULL, passed INTEGER NOT NULL, failed INTEGER NOT NULL, payload TEXT NOT NULL
);
`;

const j = (v: unknown) => (v === undefined ? null : JSON.stringify(v));
const p = <T>(s: unknown): T | undefined => (typeof s === "string" ? (JSON.parse(s) as T) : undefined);

export interface RunRow {
  id: string; name: string; startedAt: number; endedAt: number; status: string; tags: string[];
  totalTokens: number; totalCost: number; spanCount: number; failed: number; durationMs: number;
  input?: unknown; output?: unknown; error?: { type: string; message: string };
}

export interface RepoOptions {
  prices?: PriceTable;
  maxCostUsd?: number;
  maxLatencyMs?: number;
}

export class Repo {
  readonly db: DatabaseSync;
  private readonly prices: PriceTable;

  constructor(path: string, private readonly opts: RepoOptions = {}) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = OFF; PRAGMA busy_timeout = 5000;");
    this.db.exec(SCHEMA);
    this.prices = opts.prices ?? DEFAULT_PRICES;
  }

  close(): void {
    this.db.close();
  }

  // ---- settings and projects
  getSetting(key: string): string | undefined {
    const r = this.db.prepare("SELECT value FROM settings WHERE key = ?").get(key) as { value: string } | undefined;
    return r?.value;
  }
  setSetting(key: string, value: string): void {
    this.db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value);
  }
  projectByKeyHash(hash: string): { id: string; name: string } | undefined {
    return this.db.prepare("SELECT id, name FROM projects WHERE key_hash = ?").get(hash) as { id: string; name: string } | undefined;
  }
  firstProject(): { id: string; name: string } | undefined {
    return this.db.prepare("SELECT id, name FROM projects ORDER BY created_at LIMIT 1").get() as { id: string; name: string } | undefined;
  }
  createProject(name: string, keyHash: string): string {
    const id = randomUUID();
    this.db.prepare("INSERT INTO projects (id, name, key_hash, created_at) VALUES (?, ?, ?, ?)").run(id, name, keyHash, Date.now());
    return id;
  }
  replaceProjectKey(projectId: string, keyHash: string): void {
    this.db.prepare("UPDATE projects SET key_hash = ? WHERE id = ?").run(keyHash, projectId);
  }

  // ---- ingest
  insertRuns(projectId: string, runs: Run[]): { runs: number; spans: number; failures: number } {
    const insRun = this.db.prepare(
      `INSERT OR REPLACE INTO runs (id, project_id, name, started_at, ended_at, status, input, output, error, tags, total_tokens, total_cost, span_count, failed)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const insSpan = this.db.prepare(
      `INSERT OR REPLACE INTO spans (id, run_id, parent_id, kind, name, started_at, ended_at, status, input, output, error_type, error_message, model, tokens_in, tokens_out, cost, attrs)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const delFail = this.db.prepare("DELETE FROM failures WHERE run_id = ?");
    const insFail = this.db.prepare(
      "INSERT INTO failures (run_id, project_id, rule, span_id, fingerprint, detail, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    );
    let spans = 0;
    let failures = 0;
    this.db.exec("BEGIN");
    try {
      for (const run of runs) {
        let tokens = 0;
        let cost = 0;
        for (const s of run.spans) {
          const c = computeCost(s.model, s.tokensIn, s.tokensOut, this.prices);
          cost += c;
          tokens += (s.tokensIn ?? 0) + (s.tokensOut ?? 0);
          insSpan.run(
            s.id, run.id, s.parentId, s.kind, s.name, s.startedAt, s.endedAt, s.status, j(s.input), j(s.output),
            s.error?.type ?? null, s.error?.message ?? null, s.model ?? null, s.tokensIn ?? null, s.tokensOut ?? null, c, j(s.attrs),
          );
          spans++;
        }
        const found = detectFailures(run, { totalCostUsd: cost, ...(this.opts.maxCostUsd !== undefined && { maxCostUsd: this.opts.maxCostUsd }), ...(this.opts.maxLatencyMs !== undefined && { maxLatencyMs: this.opts.maxLatencyMs }) });
        insRun.run(
          run.id, projectId, run.name, run.startedAt, run.endedAt, run.status, j(run.input), j(run.output), j(run.error), JSON.stringify(run.tags),
          tokens, cost, run.spans.length, found.length ? 1 : 0,
        );
        delFail.run(run.id);
        for (const f of found) {
          insFail.run(run.id, projectId, f.rule, f.spanId, f.fingerprint, f.detail, Date.now());
          failures++;
        }
      }
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
    return { runs: runs.length, spans, failures };
  }

  // ---- reads
  private runRow(r: Record<string, unknown>, full: boolean): RunRow {
    return {
      id: r["id"] as string, name: r["name"] as string, startedAt: r["started_at"] as number, endedAt: r["ended_at"] as number,
      status: r["status"] as string, tags: p<string[]>(r["tags"]) ?? [], totalTokens: r["total_tokens"] as number, totalCost: r["total_cost"] as number,
      spanCount: r["span_count"] as number, failed: r["failed"] as number, durationMs: (r["ended_at"] as number) - (r["started_at"] as number),
      ...(full && { input: p(r["input"]), output: p(r["output"]), error: p<{ type: string; message: string }>(r["error"]) }),
    } as RunRow;
  }

  listRuns(projectId: string, q: { limit: number; offset: number; status?: string; failedOnly?: boolean; search?: string }): { total: number; runs: RunRow[] } {
    const where = ["project_id = ?"];
    const args: Array<string | number> = [projectId];
    if (q.status) { where.push("status = ?"); args.push(q.status); }
    if (q.failedOnly) where.push("failed = 1");
    if (q.search) { where.push("(name LIKE ? ESCAPE '\\' OR input LIKE ? ESCAPE '\\')"); const s = `%${q.search.replace(/[\\%_]/g, "\\$&")}%`; args.push(s, s); }
    const w = where.join(" AND ");
    const total = (this.db.prepare(`SELECT COUNT(*) AS n FROM runs WHERE ${w}`).get(...args) as { n: number }).n;
    const rows = this.db.prepare(`SELECT * FROM runs WHERE ${w} ORDER BY started_at DESC LIMIT ? OFFSET ?`).all(...args, q.limit, q.offset) as Record<string, unknown>[];
    return { total, runs: rows.map((r) => this.runRow(r, false)) };
  }

  getRun(projectId: string, id: string) {
    const r = this.db.prepare("SELECT * FROM runs WHERE id = ? AND project_id = ?").get(id, projectId) as Record<string, unknown> | undefined;
    if (!r) return undefined;
    const spans = (this.db.prepare("SELECT * FROM spans WHERE run_id = ? ORDER BY started_at, rowid").all(id) as Record<string, unknown>[]).map((s) => ({
      id: s["id"] as string, parentId: (s["parent_id"] as string | null) ?? null, kind: s["kind"] as string, name: s["name"] as string,
      startedAt: s["started_at"] as number, endedAt: s["ended_at"] as number, status: s["status"] as string,
      input: p(s["input"]), output: p(s["output"]),
      ...(s["error_type"] ? { error: { type: s["error_type"] as string, message: s["error_message"] as string } } : {}),
      ...(s["model"] ? { model: s["model"] as string } : {}),
      ...(s["tokens_in"] !== null ? { tokensIn: s["tokens_in"] as number } : {}),
      ...(s["tokens_out"] !== null ? { tokensOut: s["tokens_out"] as number } : {}),
      cost: (s["cost"] as number) ?? 0, attrs: p<Record<string, unknown>>(s["attrs"]),
    }));
    const failures = this.db.prepare("SELECT rule, span_id AS spanId, fingerprint, detail FROM failures WHERE run_id = ?").all(id);
    return { ...this.runRow(r, true), spans, failures };
  }

  listFailures(projectId: string) {
    return this.db.prepare(
      `SELECT f.fingerprint, f.rule, COUNT(*) AS count, MAX(f.created_at) AS lastSeen, MIN(f.detail) AS detail,
              (SELECT run_id FROM failures x WHERE x.project_id = f.project_id AND x.fingerprint = f.fingerprint ORDER BY id DESC LIMIT 1) AS exampleRunId,
              (SELECT r.name FROM runs r WHERE r.id = (SELECT run_id FROM failures x WHERE x.project_id = f.project_id AND x.fingerprint = f.fingerprint ORDER BY id DESC LIMIT 1)) AS runName
       FROM failures f WHERE f.project_id = ? GROUP BY f.fingerprint, f.rule ORDER BY count DESC, lastSeen DESC LIMIT 200`,
    ).all(projectId);
  }

  overview(projectId: string) {
    const r = this.db.prepare(
      `SELECT COUNT(*) AS runs, COALESCE(SUM(failed), 0) AS failedRuns, COALESCE(SUM(total_cost), 0) AS cost, COALESCE(SUM(total_tokens), 0) AS tokens,
              COALESCE(AVG(ended_at - started_at), 0) AS avgMs FROM runs WHERE project_id = ?`,
    ).get(projectId) as Record<string, number>;
    const cases = (this.db.prepare("SELECT COUNT(*) AS n FROM cases WHERE project_id = ?").get(projectId) as { n: number }).n;
    const last = this.db.prepare("SELECT score FROM suite_runs WHERE project_id = ? ORDER BY created_at DESC LIMIT 1").get(projectId) as { score: number } | undefined;
    return { ...r, cases, latestScore: last?.score ?? null };
  }

  // ---- cases
  createCaseFromRun(projectId: string, runId: string, title: string, assertions: Assertion[]): Case | undefined {
    const run = this.getRun(projectId, runId);
    if (!run) return undefined;
    const cassette: CassetteEntry[] = cassetteFromSpansLocal(run.spans);
    const id = randomUUID();
    const c: Case = { id, title, input: run.input, cassette, assertions, sourceRunId: runId };
    this.db.prepare("INSERT INTO cases (id, project_id, title, source_run_id, input, cassette, assertions, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(id, projectId, title, runId, j(run.input), JSON.stringify(cassette), JSON.stringify(assertions), Date.now());
    return c;
  }
  private caseRow(r: Record<string, unknown>): Case & { createdAt: number } {
    return {
      id: r["id"] as string, title: r["title"] as string, input: p(r["input"]), cassette: p<CassetteEntry[]>(r["cassette"]) ?? [],
      assertions: p<Assertion[]>(r["assertions"]) ?? [], ...(r["source_run_id"] ? { sourceRunId: r["source_run_id"] as string } : {}), createdAt: r["created_at"] as number,
    };
  }
  listCases(projectId: string) {
    return (this.db.prepare("SELECT * FROM cases WHERE project_id = ? ORDER BY created_at DESC").all(projectId) as Record<string, unknown>[]).map((r) => this.caseRow(r));
  }
  getCase(projectId: string, id: string) {
    const r = this.db.prepare("SELECT * FROM cases WHERE id = ? AND project_id = ?").get(id, projectId) as Record<string, unknown> | undefined;
    return r ? this.caseRow(r) : undefined;
  }
  deleteCase(projectId: string, id: string): boolean {
    return this.db.prepare("DELETE FROM cases WHERE id = ? AND project_id = ?").run(id, projectId).changes > 0;
  }

  // ---- suite runs
  saveSuiteRun(projectId: string, s: { commitSha?: string; label?: string; score: number; passed: number; failed: number; payload: unknown }): string {
    const id = randomUUID();
    this.db.prepare("INSERT INTO suite_runs (id, project_id, created_at, commit_sha, label, score, passed, failed, payload) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(id, projectId, Date.now(), s.commitSha ?? null, s.label ?? null, s.score, s.passed, s.failed, JSON.stringify(s.payload));
    return id;
  }
  listSuiteRuns(projectId: string, limit = 50) {
    return (this.db.prepare("SELECT * FROM suite_runs WHERE project_id = ? ORDER BY created_at DESC LIMIT ?").all(projectId, limit) as Record<string, unknown>[]).map((r) => ({
      id: r["id"] as string, createdAt: r["created_at"] as number, commitSha: (r["commit_sha"] as string | null) ?? undefined, label: (r["label"] as string | null) ?? undefined,
      score: r["score"] as number, passed: r["passed"] as number, failed: r["failed"] as number, payload: p(r["payload"]),
    }));
  }

  // ---- retention
  purgeOlderThan(days: number, now = Date.now()): number {
    const cutoff = now - days * 86400_000;
    this.db.exec("BEGIN");
    try {
      const ids = this.db.prepare("SELECT id FROM runs WHERE started_at < ?").all(cutoff) as { id: string }[];
      const delSpans = this.db.prepare("DELETE FROM spans WHERE run_id = ?");
      const delFail = this.db.prepare("DELETE FROM failures WHERE run_id = ?");
      for (const { id } of ids) { delSpans.run(id); delFail.run(id); }
      this.db.prepare("DELETE FROM runs WHERE started_at < ?").run(cutoff);
      this.db.exec("COMMIT");
      return ids.length;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
}
