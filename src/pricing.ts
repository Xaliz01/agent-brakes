import { BUILTIN_PRICING, DEFAULT_FALLBACK_PRICING } from "./config.js";
import type { BrakesConfig, ModelPricing } from "./types.js";

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
}

export function resolvePricing(
  model: string | undefined,
  config: Pick<BrakesConfig, "pricing" | "fallbackPricing">,
): ModelPricing {
  if (!model) {
    return config.fallbackPricing ?? DEFAULT_FALLBACK_PRICING;
  }

  const normalized = model.trim().toLowerCase();
  const userTable = config.pricing ?? {};

  // Exact match (case-insensitive) in user overrides, then built-ins
  for (const [key, value] of Object.entries(userTable)) {
    if (key.toLowerCase() === normalized) return value;
  }
  for (const [key, value] of Object.entries(BUILTIN_PRICING)) {
    if (key.toLowerCase() === normalized) {
      return userTable[key] ?? value;
    }
  }

  // Prefix / contains match for versioned model ids
  const candidates = [
    ...Object.entries(userTable),
    ...Object.entries(BUILTIN_PRICING),
  ];
  let best: { key: string; pricing: ModelPricing } | null = null;
  for (const [key, pricing] of candidates) {
    const k = key.toLowerCase();
    if (normalized.includes(k) || k.includes(normalized)) {
      if (!best || k.length > best.key.length) {
        best = { key: k, pricing };
      }
    }
  }
  if (best) return best.pricing;

  return config.fallbackPricing ?? DEFAULT_FALLBACK_PRICING;
}

/**
 * Estimated USD cost.
 * Fresh input = max(0, inputTokens - cacheReadTokens).
 */
export function estimateCostUsd(
  usage: TokenUsage,
  pricing: ModelPricing,
): number {
  const cacheRead = Math.max(0, usage.cacheReadTokens);
  const freshInput = Math.max(0, usage.inputTokens - cacheRead);
  const output = Math.max(0, usage.outputTokens);

  const cost =
    (freshInput / 1_000_000) * pricing.inputPerMillion +
    (cacheRead / 1_000_000) * pricing.cacheReadPerMillion +
    (output / 1_000_000) * pricing.outputPerMillion;

  return roundMoney(cost);
}

export function roundMoney(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

export function formatUsd(value: number): string {
  if (value < 0.01 && value > 0) {
    return `$${value.toFixed(4)}`;
  }
  return `$${value.toFixed(2)}`;
}
