/**
 * The models Cadence calls and what each token costs, from the published
 * price list (platform.claude.com/docs/en/about-claude/pricing, checked
 * 2026-12-18). The spend ledger (AiUsage.costUsd) is computed here and
 * nowhere else, so the monthly cap and Settings' figure agree with each
 * other. Pure - no I/O.
 */

/** Two tiers: fast for extraction, wording and ranking; reasoning for advice and statements. */
export const MODELS = {
  fast: "claude-haiku-5-5",
  reasoning: "claude-sonnet-5-5",
} as const;

export type ModelTier = keyof typeof MODELS;
export type ModelId = (typeof MODELS)[ModelTier];

/** USD per million tokens. `long` applies to a whole request whose prompt is over `longAbove` tokens (Haiku 5.5 only). */
interface PriceSheet {
  input: number;
  cacheWrite: number;
  cacheRead: number;
  output: number;
  long?: { above: number; input: number; cacheWrite: number; cacheRead: number; output: number };
}

export const PRICES: Record<ModelId, PriceSheet> = {
  "claude-haiku-5-5": {
    input: 0.1,
    cacheWrite: 0.125,
    cacheRead: 0.01,
    output: 0.5,
    long: { above: 100_000, input: 0.5, cacheWrite: 0.625, cacheRead: 0.05, output: 2.5 },
  },
  "claude-sonnet-5-5": { input: 2, cacheWrite: 2.5, cacheRead: 0.1, output: 10 },
};

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

/**
 * What one call cost, in USD, to six decimals: each kind of token at its
 * price (5-minute cache writes - the only TTL Cadence uses). The prompt
 * length that picks Haiku's long-context prices counts every input token,
 * cached or not, as the price list says.
 */
export function costUsd(model: ModelId, usage: TokenUsage): number {
  const base = PRICES[model];
  const prompt = usage.inputTokens + usage.cacheReadTokens + usage.cacheWriteTokens;
  const sheet = base.long && prompt > base.long.above ? base.long : base;
  const cost =
    (usage.inputTokens * sheet.input +
      usage.cacheWriteTokens * sheet.cacheWrite +
      usage.cacheReadTokens * sheet.cacheRead +
      usage.outputTokens * sheet.output) /
    1_000_000;
  return Math.round(cost * 1_000_000) / 1_000_000;
}

/**
 * The most a call could cost: every prompt token uncached and every
 * allowed output token used. The budget gate checks this against what is
 * left, so no call can cross a cap however it turns out.
 */
export function worstCaseUsd(model: ModelId, promptTokens: number, maxOutputTokens: number): number {
  return costUsd(model, { inputTokens: promptTokens, outputTokens: maxOutputTokens, cacheReadTokens: 0, cacheWriteTokens: 0 });
}
