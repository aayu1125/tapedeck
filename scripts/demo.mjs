// One command demo: starts a server, records sample runs, scores two agents, keeps the dashboard open.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { seed } from "./seed.mjs";

const root = new URL("..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
if (!existsSync(join(root, "apps/server/dist/bin.js")) || !existsSync(join(root, "apps/web/dist/index.html"))) {
  console.log("Building first (one time)...");
  const b = spawnSync("npm", ["run", "build"], { cwd: root, stdio: "inherit", shell: true });
  if (b.status !== 0) process.exit(b.status ?? 1);
}

const port = process.env.PORT ?? "4318";
const key = "demo-key-" + Math.random().toString(36).slice(2, 10);
const password = "tapedeck-demo";
const endpoint = `http://127.0.0.1:${port}`;
const db = join(mkdtempSync(join(tmpdir(), "tapedeck-")), "demo.db");

const server = spawn(process.execPath, [join(root, "apps/server/dist/bin.js")], {
  cwd: root, stdio: "inherit",
  env: { ...process.env, PORT: port, TAPEDECK_DB: db, TAPEDECK_API_KEY: key, TAPEDECK_ADMIN_PASSWORD: password },
});
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => { server.kill(); process.exit(0); });

for (let i = 0; i < 50; i++) {
  try { if ((await fetch(`${endpoint}/healthz`)).ok) break; } catch { /* not up yet */ }
  await new Promise((r) => setTimeout(r, 100));
}

console.log("\nRecording 40 sample runs through the SDK...");
console.log("SDK stats:", await seed({ endpoint, apiKey: key }));

const cli = join(root, "packages/cli/dist/bin.js");
for (const agent of ["agent.mjs", "fragile.mjs"]) {
  console.log(`\n=== Scoring examples/demo-agent/${agent} with chaos replay ===`);
  spawnSync(process.execPath, [cli, "run", "--agent", `examples/demo-agent/${agent}`, "--cases", "examples/demo-agent/cases", "--chaos", "--out", join(tmpdir(), "tapedeck-" + agent)], {
    cwd: root, stdio: "inherit", env: { ...process.env, TAPEDECK_ENDPOINT: endpoint, TAPEDECK_API_KEY: key },
  });
}

console.log(`\nDashboard: ${endpoint}\nPassword:  ${password}\nPress Ctrl+C to stop.`);
