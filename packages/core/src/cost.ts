export type PriceTable = Record<string, { inPerM: number; outPerM: number }>;

/** Illustrative defaults in USD per million tokens. Override with your own table. Unknown models cost 0 (for example local models). */
export const DEFAULT_PRICES: PriceTable = {
  "gpt-4o-mini": { inPerM: 0.15, outPerM: 0.6 },
  "gpt-4o": { inPerM: 2.5, outPerM: 10 },
};

export function computeCost(model: string | undefined, tokensIn = 0, tokensOut = 0, table: PriceTable = DEFAULT_PRICES): number {
  if (!model) return 0;
  const key = Object.keys(table).find((k) => model === k || model.startsWith(k + "-") || model.startsWith(k + ":"));
  if (!key) return 0;
  const p = table[key]!;
  return (tokensIn * p.inPerM + tokensOut * p.outPerM) / 1_000_000;
}
