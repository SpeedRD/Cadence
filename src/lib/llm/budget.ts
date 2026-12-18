/**
 * Whether an AI call may run (B2): the kill switch, the key, the monthly cap
 * and each feature's daily cap. Pure - the ledger sums come from the caller
 * (src/lib/llm/client.ts) - so the harness checks every branch.
 *
 * A refused call is not an error: the caller gets { ok: false, reason } and
 * falls back to what the app did before AI, and the ledger records the skip.
 * The gate compares the call's worst case (every prompt token uncached,
 * every allowed output token used - worstCaseUsd) with what is left, so no
 * call can cross a cap however it turns out.
 */

export const AI_FEATURES = [
  "email",
  "checkin_advice",
  "afford_advice",
  "statement",
  "inbox",
  "categorize",
  "recap",
  "goal_advice",
  "subscription_audit",
  "outlook_forecast",
] as const;
export type AiFeature = (typeof AI_FEATURES)[number];

/**
 * What each feature may spend in one day (USD), before the monthly cap.
 * Sized from the evaluation's measured cost per call (docs/ai/EVAL-REPORT.md)
 * with ample room for a busy day; AI_DAILY_CAP_<FEATURE> overrides one.
 */
export const DEFAULT_DAILY_CAPS: Record<AiFeature, number> = {
  email: 0.15,
  checkin_advice: 0.3,
  // Asked by itself after every Afford check (fix 4): about $0.005 a fresh
  // check, nothing for a repeat (cached); $1 is ~60 worst-case calls a day.
  afford_advice: 1,
  statement: 0.75,
  inbox: 0.1,
  categorize: 0.2,
  recap: 0.05,
  goal_advice: 0.2,
  subscription_audit: 0.1,
  outlook_forecast: 0.05,
};

export const DEFAULT_MONTHLY_BUDGET_USD = 10;

/**
 * Features that ran before the AI layer existed and keep running whatever
 * the kill switch says: email ingestion already called the API, so turning
 * the new features off must not turn it off (the app behaves exactly as
 * before). It is still metered, and still bounded by its daily cap.
 */
export const SWITCH_EXEMPT: ReadonlySet<AiFeature> = new Set(["email"]);

export interface AiBudgetConfig {
  /** AI_ENABLED: anything but "false" / "0" / "off" is on. */
  enabled: boolean;
  /** ANTHROPIC_API_KEY is set. */
  hasKey: boolean;
  /** AI_MONTHLY_BUDGET_USD, default 10. */
  monthlyUsd: number;
  dailyUsd: Record<AiFeature, number>;
}

function positiveNumber(value: string | undefined, fallback: number): number {
  const parsed = value === undefined || value.trim() === "" ? NaN : Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

/** The configuration from the environment (process.env by default). */
export function readBudgetConfig(env: Record<string, string | undefined> = process.env): AiBudgetConfig {
  const flag = (env.AI_ENABLED ?? "true").trim().toLowerCase();
  const dailyUsd = { ...DEFAULT_DAILY_CAPS };
  for (const feature of AI_FEATURES) {
    dailyUsd[feature] = positiveNumber(env[`AI_DAILY_CAP_${feature.toUpperCase()}`], DEFAULT_DAILY_CAPS[feature]);
  }
  return {
    enabled: !["false", "0", "off", "no"].includes(flag),
    hasKey: Boolean(env.ANTHROPIC_API_KEY && env.ANTHROPIC_API_KEY.trim()),
    monthlyUsd: positiveNumber(env.AI_MONTHLY_BUDGET_USD, DEFAULT_MONTHLY_BUDGET_USD),
    dailyUsd,
  };
}

export type SkipReason = "disabled" | "no_key" | "budget_month" | "budget_day";

export type GateResult = { allowed: true } | { allowed: false; reason: SkipReason };

/**
 * The gate. `spentMonth` is every feature's ledger cost this calendar month,
 * `spentToday` this feature's today; `worstCase` the call's own worst case.
 * Email is exempt from the switch and the monthly cap (SWITCH_EXEMPT), not
 * from its daily cap.
 */
export function gate(
  config: AiBudgetConfig,
  feature: AiFeature,
  spent: { month: number; today: number },
  worstCase: number,
): GateResult {
  const exempt = SWITCH_EXEMPT.has(feature);
  if (!config.enabled && !exempt) return { allowed: false, reason: "disabled" };
  if (!config.hasKey) return { allowed: false, reason: "no_key" };
  if (!exempt && spent.month + worstCase > config.monthlyUsd) return { allowed: false, reason: "budget_month" };
  if (spent.today + worstCase > config.dailyUsd[feature]) return { allowed: false, reason: "budget_day" };
  return { allowed: true };
}

/** Whether the AI features are on at all (switch and key): what the UI asks before offering a "Get advice" button. */
export function aiAvailable(config: AiBudgetConfig): boolean {
  return config.enabled && config.hasKey;
}
