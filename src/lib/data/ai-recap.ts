/**
 * C6's loader: the closed period's figures from the period summary (K5
 * income, K6 budget spending, the budgets), the same half a month earlier
 * for comparison, then one cached call per period and language. The
 * Dashboard reads the cached recap on render (never paying) and asks for a
 * new one only from the client, after it has rendered.
 */
import { RECAP_SYSTEM, RecapSchema, recapContent, validateRecap, type RecapAnswer, type RecapFacts } from "@/lib/ai/recap";
import { formatPeriodShort } from "@/lib/date-format";
import { cachedResult, runStructured, type AiResult } from "@/lib/llm/client";
import { periodInfo, previousComparablePeriod, previousPeriod } from "@/lib/period";

import { getPeriodSummary } from "@/lib/data/period-summary";

import type { AppContext } from "@/lib/data/context";

/** The recap stays cached long after its period: it never changes once written. */
const RECAP_TTL_HOURS = 24 * 120;

/** The facts for the period that ended last (the one before today's). Null when it had no money in or out. */
export async function loadRecapFacts(context: AppContext): Promise<RecapFacts | null> {
  const closed = periodInfo(previousPeriod(context.currentPeriod));
  const earlier = periodInfo(previousComparablePeriod(closed));
  const [summary, before] = await Promise.all([getPeriodSummary(closed, context), getPeriodSummary(earlier, context)]);
  if (summary.income === 0 && summary.totalSpent === 0) return null;
  const categories = summary.categories
    // Real categories only: the uncategorized bucket is not one to talk about.
    .filter((line) => line.categoryId !== null && (line.budgetSpent > 0 || (line.budget ?? 0) > 0))
    .map((line) => ({ name: line.name, budget: line.budget, spent: Math.round(line.budgetSpent * 100) / 100 }))
    .sort((a, b) => {
      const overA = a.budget === null ? 0 : a.spent - a.budget;
      const overB = b.budget === null ? 0 : b.spent - b.budget;
      return overB - overA || b.spent - a.spent;
    })
    .slice(0, 6);
  return {
    language: context.language,
    period: formatPeriodShort(closed, context.language),
    currency: context.displayCurrency,
    income: Math.round(summary.income),
    spent: Math.round(summary.spent),
    totalSpent: Math.round(summary.totalSpent),
    budget: Math.round(summary.periodBudget),
    left: Math.round(summary.periodBudget - summary.spent),
    categories,
    previous:
      before.income === 0 && before.totalSpent === 0
        ? null
        : { period: formatPeriodShort(earlier, context.language), spent: Math.round(before.spent), income: Math.round(before.income) },
  };
}

function recapRequest(facts: RecapFacts) {
  return {
    feature: "recap" as const,
    tier: "fast" as const,
    system: RECAP_SYSTEM,
    content: recapContent(facts),
    schema: RecapSchema,
    maxTokens: 600,
    effort: "low" as const,
    thinking: "off" as const,
    validate: (answer: RecapAnswer) => validateRecap(answer, facts),
    cache: { key: facts, ttlHours: RECAP_TTL_HOURS },
  };
}

/** The recap already written for the closed period, if any - free to read on render. */
export async function getCachedRecap(context: AppContext): Promise<{ facts: RecapFacts; recap: RecapAnswer } | null> {
  const facts = await loadRecapFacts(context);
  if (!facts) return null;
  const recap = await cachedResult("recap", "fast", facts, RecapSchema);
  return recap ? { facts, recap } : null;
}

/** Writes (or reuses) the closed period's recap. */
export async function generateRecap(context: AppContext): Promise<AiResult<RecapAnswer> | null> {
  const facts = await loadRecapFacts(context);
  if (!facts) return null;
  return runStructured(recapRequest(facts));
}
