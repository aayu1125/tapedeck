import type { SuiteResult } from "./suite.js";

const esc = (s: string) => s.replace(/[<>&"']/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" })[c]!);

export function toJUnit(r: SuiteResult): string {
  const cases = r.cases.map((c) => {
    const failed = c.assertions.filter((a) => a.status === "fail");
    const body = c.passed ? "" : `<failure message="${esc(failed[0]?.message ?? c.error ?? "failed")}">${esc(failed.map((a) => `${a.type}: ${a.message}`).join("\n"))}</failure>`;
    return `<testcase classname="tapedeck" name="${esc(c.title)}" time="${(c.latencyMs / 1000).toFixed(3)}">${body}</testcase>`;
  });
  return `<?xml version="1.0" encoding="UTF-8"?>\n<testsuite name="tapedeck" tests="${r.cases.length}" failures="${r.failed}">\n${cases.join("\n")}\n</testsuite>\n`;
}

export function toMarkdown(r: SuiteResult, extra?: { regressions: string[]; scoreDrop: number }): string {
  const lines: string[] = [];
  lines.push(`## Tapedeck reliability: ${r.score.score}/100`);
  lines.push("");
  lines.push(`Cases: **${r.passed} passed**, **${r.failed} failed**${r.chaos ? ` · Chaos: ${r.chaos.survived} survived, ${r.chaos.failed} failed${r.chaos.unverifiable ? `, ${r.chaos.unverifiable} unverifiable` : ""}` : ""}`);
  if (extra?.regressions.length) lines.push("", `**Regressions (passed before, fail now):** ${extra.regressions.join(", ")}`);
  if (extra && extra.scoreDrop > 0) lines.push("", `Score dropped by ${extra.scoreDrop} points compared with the baseline.`);
  lines.push("", "| Case | Result | Steps | Chaos | Notes |", "|---|---|---|---|---|");
  for (const c of r.cases) {
    const note = c.passed ? "" : (c.assertions.find((a) => a.status === "fail")?.message ?? c.error ?? "").replace(/\|/g, "\\|").slice(0, 120);
    const chaos = c.chaos ? `${c.chaos.survived}/${c.chaos.survived + c.chaos.failed}` : "-";
    lines.push(`| ${c.title.replace(/\|/g, "\\|")} | ${c.passed ? "pass" : "FAIL"} | ${c.steps} | ${chaos} | ${note} |`);
  }
  const broken = r.cases.flatMap((c) => (c.chaos?.variants ?? []).filter((v) => v.verdict === "failed").map((v) => ({ c, v })));
  if (broken.length) {
    lines.push("", "### Where the agent broke under chaos", "");
    for (const { c, v } of broken.slice(0, 15)) lines.push(`- **${c.title}**: ${v.description} -> ${v.reason}`);
    if (broken.length > 15) lines.push(`- ...and ${broken.length - 15} more`);
  }
  lines.push("", `Score parts: ${r.score.parts.map((p) => `${p.name} ${Math.round(p.value * 100)}% (weight ${p.weight})`).join(", ")}`);
  return lines.join("\n") + "\n";
}

export function toTerminal(r: SuiteResult): string {
  const out: string[] = [];
  for (const c of r.cases) {
    out.push(`${c.passed ? "PASS" : "FAIL"}  ${c.title}  (${c.steps} steps, ${c.latencyMs} ms)${c.stable ? "" : "  [unstable]"}`);
    for (const a of c.assertions.filter((x) => x.status === "fail")) out.push(`        - ${a.message}`);
    if (c.chaos) out.push(`        chaos: ${c.chaos.survived} survived, ${c.chaos.failed} failed${c.chaos.unverifiable ? `, ${c.chaos.unverifiable} unverifiable` : ""}`);
    for (const v of (c.chaos?.variants ?? []).filter((x) => x.verdict === "failed").slice(0, 3)) out.push(`          x ${v.description}: ${v.reason}`);
  }
  out.push("", `Reliability score: ${r.score.score}/100   (${r.passed} passed, ${r.failed} failed)`);
  return out.join("\n");
}
