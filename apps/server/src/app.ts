import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import fastifyStatic from "@fastify/static";
import { existsSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { AssertionSchema, TraceBatchSchema, CaseSchema } from "@tapedeck/core";
import { Repo, type RepoOptions } from "./repo.js";
import { RateLimiter, hashPassword, newApiKey, parseCookies, sha256, signSession, verifyPassword, verifySession } from "./security.js";
import { OtlpSchema, otlpToRuns } from "./otlp.js";

export interface ServerOptions extends RepoOptions {
  dbPath?: string;
  apiKey?: string;
  adminPassword?: string;
  retentionDays?: number;
  webRoot?: string;
  logger?: boolean;
  secureCookies?: boolean;
}

export interface Built {
  app: FastifyInstance;
  repo: Repo;
  /** Printed once when the server created a key or password for you. */
  bootstrap: { apiKey?: string; adminPassword?: string };
  projectId: string;
}

const COOKIE = "td_session";
const SESSION_MS = 12 * 3600_000;

export async function buildServer(opts: ServerOptions = {}): Promise<Built> {
  const repo = new Repo(opts.dbPath ?? ":memory:", opts);
  const bootstrap: Built["bootstrap"] = {};

  // --- first-run setup: secret, project key, admin password
  if (!repo.getSetting("session_secret")) repo.setSetting("session_secret", randomBytes(32).toString("hex"));
  const secret = repo.getSetting("session_secret")!;

  let project = repo.firstProject();
  if (opts.apiKey) {
    const hash = sha256(opts.apiKey);
    if (!project) project = { id: repo.createProject("default", hash), name: "default" };
    else if (!repo.projectByKeyHash(hash)) repo.replaceProjectKey(project.id, hash);
  } else if (!project) {
    const key = newApiKey();
    project = { id: repo.createProject("default", sha256(key)), name: "default" };
    bootstrap.apiKey = key;
  }
  const projectId = project.id;

  if (opts.adminPassword) repo.setSetting("admin_hash", hashPassword(opts.adminPassword));
  else if (!repo.getSetting("admin_hash")) {
    const pw = randomBytes(9).toString("base64url");
    repo.setSetting("admin_hash", hashPassword(pw));
    bootstrap.adminPassword = pw;
  }

  const app = Fastify({ logger: opts.logger ?? false, bodyLimit: 5 * 1024 * 1024 });
  const loginLimit = new RateLimiter(10, 60_000);

  // --- security headers on every response
  app.addHook("onSend", async (_req, reply) => {
    reply.header("x-content-type-options", "nosniff");
    reply.header("referrer-policy", "no-referrer");
    reply.header("x-frame-options", "DENY");
    reply.header("content-security-policy", "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  });

  // --- auth for /v1: project key (Bearer) or admin session cookie
  type Auth = { projectId: string; via: "key" | "session" };
  const auth = (req: FastifyRequest): Auth | undefined => {
    const h = req.headers.authorization;
    if (h?.startsWith("Bearer ")) {
      const p = repo.projectByKeyHash(sha256(h.slice(7).trim()));
      return p ? { projectId: p.id, via: "key" } : undefined;
    }
    if (verifySession(secret, parseCookies(req.headers.cookie)[COOKIE])) return { projectId, via: "session" };
    return undefined;
  };
  const guard = (req: FastifyRequest, reply: FastifyReply, mutating: boolean): Auth | undefined => {
    const a = auth(req);
    if (!a) { void reply.code(401).send({ error: "unauthorized" }); return undefined; }
    if (mutating && a.via === "session" && req.headers["x-requested-with"] !== "tapedeck") {
      void reply.code(403).send({ error: "missing x-requested-with header" });
      return undefined;
    }
    return a;
  };

  app.get("/healthz", async () => ({ ok: true }));

  // --- admin login for the dashboard
  app.post("/api/login", async (req, reply) => {
    if (!loginLimit.allow(req.ip)) return reply.code(429).send({ error: "too many attempts, wait a minute" });
    const body = z.object({ password: z.string().min(1).max(200) }).safeParse(req.body);
    if (!body.success || !verifyPassword(body.data.password, repo.getSetting("admin_hash")!)) {
      await new Promise((r) => setTimeout(r, 400));
      return reply.code(401).send({ error: "wrong password" });
    }
    const token = signSession(secret, SESSION_MS);
    reply.header("set-cookie", `${COOKIE}=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_MS / 1000}${opts.secureCookies ? "; Secure" : ""}`);
    return { ok: true };
  });
  app.post("/api/logout", async (_req, reply) => {
    reply.header("set-cookie", `${COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`);
    return { ok: true };
  });
  app.get("/api/session", async (req) => ({ authenticated: verifySession(secret, parseCookies(req.headers.cookie)[COOKIE]) }));

  // --- ingest
  app.post("/v1/traces", async (req, reply) => {
    const a = guard(req, reply, true); if (!a) return;
    const parsed = TraceBatchSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid batch", details: parsed.error.issues.slice(0, 5).map((i) => `${i.path.join(".")}: ${i.message}`) });
    return reply.code(202).send(repo.insertRuns(a.projectId, parsed.data.runs));
  });
  app.post("/v1/otlp/traces", async (req, reply) => {
    const a = guard(req, reply, true); if (!a) return;
    const parsed = OtlpSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid OTLP payload" });
    const runs = otlpToRuns(parsed.data);
    if (runs.length === 0) return reply.code(202).send({ runs: 0, spans: 0, failures: 0 });
    const checked = TraceBatchSchema.safeParse({ runs });
    if (!checked.success) return reply.code(400).send({ error: "payload too large or invalid" });
    return reply.code(202).send(repo.insertRuns(a.projectId, checked.data.runs));
  });

  // --- reads
  const Page = z.object({
    limit: z.coerce.number().int().min(1).max(200).default(50), offset: z.coerce.number().int().min(0).default(0),
    status: z.enum(["ok", "error"]).optional(), failed: z.enum(["1"]).optional(), q: z.string().max(100).optional(),
  });
  app.get("/v1/overview", async (req, reply) => { const a = guard(req, reply, false); if (!a) return; return repo.overview(a.projectId); });
  app.get("/v1/runs", async (req, reply) => {
    const a = guard(req, reply, false); if (!a) return;
    const q = Page.safeParse(req.query);
    if (!q.success) return reply.code(400).send({ error: "invalid query" });
    return repo.listRuns(a.projectId, { limit: q.data.limit, offset: q.data.offset, ...(q.data.status && { status: q.data.status }), failedOnly: q.data.failed === "1", ...(q.data.q && { search: q.data.q }) });
  });
  app.get<{ Params: { id: string } }>("/v1/runs/:id", async (req, reply) => {
    const a = guard(req, reply, false); if (!a) return;
    return repo.getRun(a.projectId, req.params.id) ?? reply.code(404).send({ error: "not found" });
  });
  app.get("/v1/failures", async (req, reply) => { const a = guard(req, reply, false); if (!a) return; return { groups: repo.listFailures(a.projectId) }; });

  // --- cases
  const NewCase = z.object({ runId: z.string().min(1).max(64), title: z.string().min(1).max(200), assertions: z.array(AssertionSchema).max(50).default([]) });
  app.post("/v1/cases", async (req, reply) => {
    const a = guard(req, reply, true); if (!a) return;
    const b = NewCase.safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: "invalid case" });
    const c = repo.createCaseFromRun(a.projectId, b.data.runId, b.data.title, b.data.assertions);
    return c ? reply.code(201).send(c) : reply.code(404).send({ error: "run not found" });
  });
  app.get("/v1/cases", async (req, reply) => { const a = guard(req, reply, false); if (!a) return; return { cases: repo.listCases(a.projectId) }; });
  app.get<{ Params: { id: string } }>("/v1/cases/:id", async (req, reply) => {
    const a = guard(req, reply, false); if (!a) return;
    return repo.getCase(a.projectId, req.params.id) ?? reply.code(404).send({ error: "not found" });
  });
  app.delete<{ Params: { id: string } }>("/v1/cases/:id", async (req, reply) => {
    const a = guard(req, reply, true); if (!a) return;
    return repo.deleteCase(a.projectId, req.params.id) ? { ok: true } : reply.code(404).send({ error: "not found" });
  });
  // validate a case file shape (used by the CLI when uploading)
  app.post("/v1/cases/validate", async (req, reply) => {
    const a = guard(req, reply, true); if (!a) return;
    const r = CaseSchema.safeParse(req.body);
    return r.success ? { ok: true } : reply.code(400).send({ error: "invalid case", details: r.error.issues.slice(0, 5).map((i) => `${i.path.join(".")}: ${i.message}`) });
  });

  // --- suite runs (CLI results)
  const Suite = z.object({
    commitSha: z.string().max(80).optional(), label: z.string().max(120).optional(),
    score: z.number().int().min(0).max(100), passed: z.number().int().min(0), failed: z.number().int().min(0), payload: z.unknown(),
  });
  app.post("/v1/suite-runs", async (req, reply) => {
    const a = guard(req, reply, true); if (!a) return;
    const b = Suite.safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: "invalid suite run" });
    return reply.code(201).send({ id: repo.saveSuiteRun(a.projectId, { ...b.data, ...(b.data.commitSha && { commitSha: b.data.commitSha }) } as never) });
  });
  app.get("/v1/suite-runs", async (req, reply) => { const a = guard(req, reply, false); if (!a) return; return { suiteRuns: repo.listSuiteRuns(a.projectId) }; });

  // --- dashboard files
  const webRoot = opts.webRoot;
  if (webRoot && existsSync(webRoot)) {
    await app.register(fastifyStatic, { root: webRoot, wildcard: false });
    app.get("/*", async (req, reply) => {
      if (req.url.startsWith("/v1/") || req.url.startsWith("/api/")) return reply.code(404).send({ error: "not found" });
      return reply.sendFile("index.html");
    });
  }

  // --- retention job
  const days = opts.retentionDays ?? 30;
  if (days > 0) {
    const t = setInterval(() => { try { repo.purgeOlderThan(days); } catch { /* keep serving */ } }, 6 * 3600_000);
    t.unref();
    app.addHook("onClose", async () => clearInterval(t));
  }
  app.addHook("onClose", async () => repo.close());

  return { app, repo, bootstrap, projectId };
}
