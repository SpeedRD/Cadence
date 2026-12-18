/**
 * C1's loader: the Step 4 facts for one check-in - each flexible category's
 * live suggestion (resolveFlexibleCategories against the room the wizard
 * reports), its last budget, average and last spending over the one history
 * window (K9, spending), the plan period's heavy payments and its goals -
 * then one cached call to the reasoning model. Reads only.
 */
import {
  CHECKIN_ADVICE_SYSTEM,
  CheckinAdviceSchema,
  adviceRows,
  checkinAdviceContent,
  validateCheckinAdvice,
  type AppliedAdviceRow,
  type CheckinAdviceFacts,
} from "@/lib/ai/checkin-advice";
import { convert } from "@/lib/currency";
import { toISODate } from "@/lib/date";
import { formatPeriodShort } from "@/lib/date-format";
import { comparableHistory } from "@/lib/history-window";
import { runStructured, type AiFailReason } from "@/lib/llm/client";
import { num } from "@/lib/money";
import { resolveFlexibleCategories } from "@/lib/payday";
import { periodInfo, type PeriodRef } from "@/lib/period";
import { prisma } from "@/lib/prisma";

import { loadBudgetSpent } from "@/lib/data/budget-spending";
import { loadHistoryBounds } from "@/lib/data/history-window";
import { getPaydayCheckinDraft } from "@/lib/data/payday";

import type { AppContext } from "@/lib/data/context";

/** How many complete comparable periods the average reads. */
const ADVICE_HISTORY = 3;

export async function loadCheckinAdviceFacts(
  context: AppContext,
  ref: PeriodRef,
  available: number,
  planned: Record<string, number>,
): Promise<CheckinAdviceFacts | null> {
  const draft = await getPaydayCheckinDraft(context, ref);
  if (draft.flexibleCategories.length === 0) return null;
  const resolved = resolveFlexibleCategories(draft.flexibleCategories, available);
  const bounds = await loadHistoryBounds(context);
  const history = comparableHistory(ref, context.today, "spending", { bounds }).slice(0, ADVICE_HISTORY);
  const categoryIds = resolved.map((category) => category.categoryId);
  const [spent, budgets] = await Promise.all([
    loadBudgetSpent(history, context),
    history.length === 0
      ? []
      : prisma.budget.findMany({
          where: { categoryId: { in: categoryIds }, OR: history.map((period) => ({ year: period.year, month: period.month, period: period.period })) },
          select: { year: true, month: true, period: true, categoryId: true, amount: true, currency: true },
        }),
  ]);
  const toDisplay = (amount: number, currency: string) => convert(amount, currency, context.displayCurrency, context.rates);
  return {
    language: context.language,
    period: formatPeriodShort(periodInfo(ref), context.language),
    currency: context.displayCurrency,
    available: Math.round(available),
    categories: resolved.map((category) => {
      const values = history.flatMap((period) => {
        const figures = spent.get(period.key);
        return figures ? [figures.byCategory.get(category.categoryId)?.spent ?? 0] : [];
      });
      const lastBudgetRow = history
        .map((period) => budgets.find((row) => row.categoryId === category.categoryId && periodInfo(row).key === period.key))
        .find((row) => row !== undefined);
      return {
        categoryId: category.categoryId,
        name: category.name,
        planned: Math.round(planned[category.categoryId] ?? category.plannedAmount),
        suggested: Math.round(category.suggestedAmount),
        lastBudget: lastBudgetRow ? Math.round(toDisplay(num(lastBudgetRow.amount), lastBudgetRow.currency)) : null,
        average: values.length > 0 ? values.reduce((sum, value) => sum + value, 0) / values.length : null,
        lastSpent: values.length > 0 ? values[0] : null,
        periods: values.length,
      };
    }),
    heavyPayments: [...draft.subscriptions]
      .sort((a, b) => b.amount - a.amount)
      .slice(0, 5)
      .map((payment) => ({ name: payment.name, amount: Math.round(payment.amount), date: toISODate(payment.nextDate) })),
    goals: draft.goals
      .filter((goal) => goal.recommendedAmount > 0)
      .slice(0, 5)
      .map((goal) => ({ name: goal.name, thisPeriod: Math.round(goal.recommendedAmount), targetDate: goal.targetDate ? toISODate(goal.targetDate) : null })),
  };
}

export type CheckinAdviceOutcome =
  | { ok: true; summary: string; rows: AppliedAdviceRow[] }
  | { ok: false; reason: AiFailReason | "no_categories" };

export async function getCheckinAdvice(facts: CheckinAdviceFacts): Promise<CheckinAdviceOutcome> {
  const result = await runStructured({
    feature: "checkin_advice",
    tier: "reasoning",
    system: CHECKIN_ADVICE_SYSTEM,
    content: checkinAdviceContent(facts),
    schema: CheckinAdviceSchema,
    maxTokens: 1500,
    effort: "low",
    validate: (answer) => validateCheckinAdvice(answer, facts),
    cache: { key: facts, ttlHours: 24 * 16 },
  });
  if (!result.ok) return { ok: false, reason: result.reason };
  return { ok: true, summary: result.data.summary, rows: adviceRows(result.data, facts) };
}
