export interface ScoreInput {
  /** share of cases that pass, 0 to 1 */
  passRate: number;
  /** share of chaos variants survived, 0 to 1 (leave out when chaos was not run) */
  chaosSurvival?: number;
  /** share of cases that gave the same result on every repeat, 0 to 1 */
  stability?: number;
  /** share of cases inside their cost and latency budget, 0 to 1 */
  budgetOk?: number;
}

export const WEIGHTS = { passRate: 50, chaosSurvival: 30, stability: 10, budgetOk: 10 } as const;

export interface Score {
  score: number;
  parts: Array<{ name: keyof typeof WEIGHTS; value: number; weight: number }>;
}

const clamp = (n: number) => Math.min(1, Math.max(0, n));

/** Reliability score 0-100. Only the parts that were measured count; weights are re-scaled. */
export function reliabilityScore(input: ScoreInput): Score {
  const parts: Score["parts"] = [{ name: "passRate", value: clamp(input.passRate), weight: WEIGHTS.passRate }];
  if (input.chaosSurvival !== undefined) parts.push({ name: "chaosSurvival", value: clamp(input.chaosSurvival), weight: WEIGHTS.chaosSurvival });
  if (input.stability !== undefined) parts.push({ name: "stability", value: clamp(input.stability), weight: WEIGHTS.stability });
  if (input.budgetOk !== undefined) parts.push({ name: "budgetOk", value: clamp(input.budgetOk), weight: WEIGHTS.budgetOk });
  const total = parts.reduce((n, p) => n + p.weight, 0);
  const score = Math.round((parts.reduce((n, p) => n + p.value * p.weight, 0) / total) * 100);
  return { score, parts };
}

export function badgeColor(score: number): string {
  if (score >= 90) return "#3fb950";
  if (score >= 75) return "#a3c93a";
  if (score >= 60) return "#d29922";
  return "#e5534b";
}

/** A small SVG badge, no external service needed. */
export function badgeSvg(score: number, label = "reliability"): string {
  const right = `${score}/100`;
  const lw = 8 + label.length * 6.4;
  const rw = 10 + right.length * 6.6;
  const w = Math.round(lw + rw);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="20" role="img" aria-label="${label}: ${right}"><title>${label}: ${right}</title><rect width="${Math.round(lw)}" height="20" rx="3" fill="#2b2f36"/><rect x="${Math.round(lw)}" width="${Math.round(rw)}" height="20" rx="3" fill="${badgeColor(score)}"/><g fill="#fff" font-family="Verdana,DejaVu Sans,sans-serif" font-size="11" text-anchor="middle"><text x="${Math.round(lw / 2)}" y="14">${label}</text><text x="${Math.round(lw + rw / 2)}" y="14" font-weight="bold">${right}</text></g></svg>`;
}
