#!/usr/bin/env node
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildServer } from "./app.js";

const env = process.env;
const here = dirname(fileURLToPath(import.meta.url));
const candidates = [env["TAPEDECK_WEB"], resolve(here, "../../web/dist"), resolve(here, "../web")].filter(Boolean) as string[];
const webRoot = candidates.find((p) => existsSync(p));

const port = Number(env["PORT"] ?? 4318);
const host = env["HOST"] ?? "127.0.0.1";
const { app, bootstrap } = await buildServer({
  dbPath: env["TAPEDECK_DB"] ?? "./data/tapedeck.db",
  ...(env["TAPEDECK_API_KEY"] && { apiKey: env["TAPEDECK_API_KEY"] }),
  ...(env["TAPEDECK_ADMIN_PASSWORD"] && { adminPassword: env["TAPEDECK_ADMIN_PASSWORD"] }),
  retentionDays: Number(env["TAPEDECK_RETENTION_DAYS"] ?? 30),
  ...(env["TAPEDECK_MAX_COST_USD"] && { maxCostUsd: Number(env["TAPEDECK_MAX_COST_USD"]) }),
  ...(env["TAPEDECK_MAX_LATENCY_MS"] && { maxLatencyMs: Number(env["TAPEDECK_MAX_LATENCY_MS"]) }),
  ...(webRoot && { webRoot }),
  logger: env["TAPEDECK_LOG"] === "1",
  secureCookies: env["TAPEDECK_SECURE_COOKIES"] === "1",
});

await app.listen({ port, host });
console.log(`Tapedeck is running at http://${host === "0.0.0.0" ? "localhost" : host}:${port}`);
if (!webRoot) console.log("(dashboard files not found; run `npm run build` first)");
if (bootstrap.apiKey) console.log(`\nProject API key (shown once, save it): ${bootstrap.apiKey}`);
if (bootstrap.adminPassword) console.log(`Dashboard password (shown once, save it): ${bootstrap.adminPassword}\n`);

for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => void app.close().then(() => process.exit(0)));
