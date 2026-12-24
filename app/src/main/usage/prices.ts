// API LIST PRICES, in USD per million tokens. Used ONLY for "API-equivalent" estimates in the Usage view: on a
// subscription plan nobody is billed these amounts. Greenlight never pays for, resells or routes Claude usage.
// Update the table (and `PRICES_AS_OF`) when list prices change.
import type { UsageTokens } from "@shared/wave8";

export const PRICES_AS_OF = "2026-11-20";

export interface ModelPrice {
  input: number;
  output: number;
  cacheWrite5m: number;
  cacheWrite1h: number;
  cacheRead: number;
}

/** 5m cache writes are 1.25x input and 1h writes 2x input unless a model says otherwise. */
const p = (input: number, output: number, cacheRead: number, over: Partial<ModelPrice> = {}): ModelPrice => ({
  input,
  output,
  cacheWrite5m: input * 1.25,
  cacheWrite1h: input * 2,
  cacheRead,
  ...over,
});

/** Model-id prefixes, most specific first (the first match wins). */
export const PRICE_TABLE: ReadonlyArray<readonly [prefix: string, price: ModelPrice]> = [
  ["claude-fable-5-2", p(8, 40, 0.2, { cacheWrite5m: 10, cacheWrite1h: 16 })],
  ["claude-fable-5-1", p(10, 50, 0.25)],
  ["claude-fable-5", p(10, 50, 1)],
  ["claude-opus-5-5", p(4, 20, 0.2)],
  ["claude-opus-5", p(5, 25, 0.5)],
  ["claude-opus-4-8", p(5, 25, 0.5)],
  // Opus 4.5-4.7 were already on the newer $5 / $25 pricing.
  ["claude-opus-4-7", p(5, 25, 0.5)],
  ["claude-opus-4-6", p(5, 25, 0.5)],
  ["claude-opus-4-5", p(5, 25, 0.5)],
  ["claude-sonnet-5-5", p(2, 10, 0.1)],
  ["claude-sonnet-5", p(2, 10, 0.2)],
  ["claude-haiku-5-5", p(0.1, 0.5, 0.01)], // the 100K-or-less-prompt rate
  ["claude-haiku-4-5", p(1, 5, 0.1)],
  ["claude-sonnet-4", p(3, 15, 0.3)], // older 4.x Sonnet
  ["claude-opus-4", p(15, 75, 1.5)], // older Opus 4.x
];

/** Drops a trailing date (`-20250929`) and any `[1m]`-style suffix so dated ids match. */
export function normalizeModel(model: string): string {
  return model
    .trim()
    .toLowerCase()
    .replace(/\[[^\]]*\]$/, "")
    .replace(/-\d{8}$/, "");
}

/** The list price for a model id, or null when it's unknown ("unpriced"). */
export function priceFor(model: string): ModelPrice | null {
  const m = normalizeModel(model);
  for (const [prefix, price] of PRICE_TABLE) {
    if (m === prefix || m.startsWith(prefix + "-")) return price;
  }
  return null;
}

/** API-equivalent cost of some tokens. Unknown models cost 0. */
export function costUsd(model: string, t: UsageTokens): number {
  const price = priceFor(model);
  if (!price) return 0;
  return (
    (t.input * price.input +
      t.output * price.output +
      t.cacheWrite5m * price.cacheWrite5m +
      t.cacheWrite1h * price.cacheWrite1h +
      t.cacheRead * price.cacheRead) /
    1_000_000
  );
}
