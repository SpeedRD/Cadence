/**
 * The Dashboard hero said once, in words, from the period summary's own
 * figures (getPeriodSummary in src/lib/data/period-summary.ts): what is left
 * of this period's budget (or how far over it the spending is), per day while
 * there is something left, and the three-line sum behind it - budgeted,
 * spent, left. Nothing is computed a second way:
 *
 *   left      safeToSpend (periodBudget - spent), signed
 *   per day   safeToSpendPerDay, only when above 0
 *   outside   totalSpent - spent: payments and savings the budget does not
 *             cover, said apart
 */
import { round2 } from "@/lib/money";

import type { PeriodSummary } from "@/lib/data/period-summary";

export interface PeriodHeadline {
  /** Spending is past the period's budget. */
  over: boolean;
  /** How much is left, or how far over: |safeToSpend|. */
  amount: number;
  /** safeToSpendPerDay while it is above 0; null otherwise. */
  perDay: number | null;
  daysRemaining: number;
  budgeted: number;
  spent: number;
  /** budgeted - spent, signed: safeToSpend. */
  left: number;
  /** What left the accounts outside the budget (payments, savings); 0 when nothing did. */
  outsideBudget: number;
  /** The plan's room in no budget (recommended.unallocated), passed through; 0 unless over. */
  unbudgetedRoom: number;
}

export function periodHeadline(
  summary: Pick<PeriodSummary, "periodBudget" | "spent" | "totalSpent" | "safeToSpend" | "safeToSpendPerDay" | "daysRemaining">,
  unallocated = 0,
): PeriodHeadline {
  return {
    over: summary.safeToSpend < 0,
    amount: Math.abs(summary.safeToSpend),
    perDay: summary.safeToSpendPerDay > 0 ? summary.safeToSpendPerDay : null,
    daysRemaining: summary.daysRemaining,
    budgeted: summary.periodBudget,
    spent: summary.spent,
    left: summary.safeToSpend,
    outsideBudget: Math.max(0, round2(summary.totalSpent - summary.spent)),
    unbudgetedRoom: summary.safeToSpend < 0 ? Math.max(0, unallocated) : 0,
  };
}
