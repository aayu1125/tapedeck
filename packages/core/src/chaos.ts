import type { CassetteEntry } from "./schemas.js";

export type Mutation = "timeout" | "empty" | "malformed" | "wrong_type" | "error_500" | "slow";
export const DEFAULT_MUTATIONS: Mutation[] = ["timeout", "empty", "malformed", "wrong_type", "error_500"];

export interface ChaosVariant {
  id: string;
  entryIndex: number;
  tool: string;
  mutation: Mutation;
  description: string;
  cassette: CassetteEntry[];
}

function mutate(entry: CassetteEntry, mutation: Mutation): CassetteEntry {
  const base: CassetteEntry = { name: entry.name, args: entry.args };
  switch (mutation) {
    case "timeout":
      return { ...base, error: { type: "TimeoutError", message: `tool ${entry.name} timed out` } };
    case "error_500":
      return { ...base, error: { type: "HttpError", message: "500 Internal Server Error" } };
    case "empty":
      return { ...base, result: null };
    case "malformed":
      return { ...base, result: '{"broken": [1, 2,' };
    case "wrong_type":
      return { ...base, result: typeof entry.result === "string" ? { value: entry.result } : "unexpected string" };
    case "slow":
      return { ...entry, delayMs: 800 };
  }
}

/** Make copies of a cassette where one tool result at a time is broken on purpose. */
export function chaosVariants(
  cassette: CassetteEntry[],
  opts: { mutations?: Mutation[]; max?: number } = {},
): ChaosVariant[] {
  const mutations = opts.mutations ?? DEFAULT_MUTATIONS;
  const all: ChaosVariant[] = [];
  cassette.forEach((entry, i) => {
    for (const m of mutations) {
      const copy = cassette.map((e) => ({ ...e }));
      copy[i] = mutate(entry, m);
      all.push({
        id: `${i}:${entry.name}:${m}`,
        entryIndex: i,
        tool: entry.name,
        mutation: m,
        description: `${entry.name} (call ${i + 1}) -> ${m}`,
        cassette: copy,
      });
    }
  });
  const max = opts.max ?? 30;
  if (all.length <= max) return all;
  const step = all.length / max;
  return Array.from({ length: max }, (_, k) => all[Math.floor(k * step)]!);
}
