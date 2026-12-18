/**
 * Pure calculation logic for the Afford calculator: can a purchase paid in
 * installments be carried by the pay periods its installments fall in?
 *
 * No I/O here. src/lib/data/afford.ts assembles the per-period projections
 * from history and calls evaluateAffordability(); the "I bought this" action
 * runs the very same evaluation server-side before it writes anything, so the
 * verdict the user acknowledged is the one that gates the write.
 *
 * Two checks per affected period, both against projected figures - or, for a
 * period whose payday check-in is confirmed, against what it confirmed (see
 * projectPeriods in src/lib/data/afford.ts):
 *
 *   account buffer   the chosen account's projected income, less what its
 *                    recurring items owe in the period, less its share of the
 *                    period's essential fixed spending, less this purchase's
 *                    installment(s) due in the period, must stay at or above
 *                    that account's own protected buffer (the same
 *                    defaultProtectedBuffer() the check-in applies per account).
 *   flexible room    the period's projected available-for-flexible - income
 *                    across every active account, less every recurring item
 *                    due in the period, the essential fixed categories and
 *                    every account's buffer, the app's own definition in
 *                    availableForFlexibleCategories() - less the installment(s),
 *                    must stay non-negative.
 *
 * Installments landing in the same period are summed before either check runs;
 * a period is never judged one installment at a time.
 */
import { convert, type RateTable } from "@/lib/currency";
import { startOfDay } from "@/lib/date";
import { round2 } from "@/lib/money";
import {
  flexibleRoomFrom,
  recommendationFor,
  roomLeftAfterSpending,
  unallocatedRoom,
  type FlexibleRoom,
  type FlexibleRoomBasis,
} from "@/lib/flexible-room";
import type { PeriodBudget } from "@/lib/budget-spending";
import type { GoalFundingDraw } from "@/lib/payday";
import { daysRemainingInPeriod, periodForDate, type PeriodInfo } from "@/lib/period";
import { advanceDate } from "@/lib/recurring";
import { periodBreakdown, type PeriodBreakdown } from "@/lib/afford-breakdown";
import type { AccountIncomeProjection } from "@/lib/income-pattern";

import type { RecurringFrequency } from "@/generated/prisma/enums";

/** The most installments one purchase can be split into (ten years of monthly payments). */
export const MAX_INSTALLMENTS = 120;

/**
 * The one amount every installment is: `total` divided into `count` equal
 * parts, rounded to the cent. Every row of the schedule, every figure the
 * checks subtract and the amount the RecurringItem posts are this same number,
 * so nothing the calculator evaluated can differ from what later posts.
 * Rounding can leave the parts a few cents off the entered price
 * (100 / 3 -> 33.33 x 3 = 99.99); the schedule shows that difference rather
 * than hiding it in a larger last installment, which a single-amount
 * recurring item could never post. 0 when there is nothing to split.
 */
export function equalInstallmentAmount(total: number, count: number): number {
  if (count <= 0 || !Number.isFinite(total) || total <= 0) return 0;
  return round2(total / count);
}

/**
 * The due date of each installment: `firstDate`, then advanceDate() applied
 * with the first date's own day as the anchor - exactly the walk posting will
 * take once the plan is a RecurringItem, so the calculator and the ledger
 * agree on every date (Jan 31 -> Feb 28 -> Mar 31, never Mar 28).
 */
export function installmentDates(
  firstDate: Date,
  frequency: RecurringFrequency,
  count: number,
): Date[] {
  const anchorDay = firstDate.getUTCDate();
  const dates: Date[] = [];
  let cursor = startOfDay(firstDate);
  for (let i = 0; i < count; i += 1) {
    dates.push(cursor);
    cursor = advanceDate(cursor, frequency, anchorDay);
  }
  return dates;
}

export interface Installment {
  /** 1-based position in the plan. */
  index: number;
  date: Date;
  /** In the purchase's currency. */
  amount: number;
  /** periodForDate(date).key - which pay period carries this installment. */
  periodKey: string;
}

/** One installment per date, each for the same `amount`, tagged with the pay period it lands in. */
export function buildInstallments(dates: Date[], amount: number): Installment[] {
  return dates.map((date, i) => ({
    index: i + 1,
    date,
    amount: round2(amount),
    periodKey: periodForDate(date).key,
  }));
}

/**
 * An installment dated before `today` is already paid: the purchase was made
 * and the money has left, so it belongs to no check ahead and is never
 * posted. One dated today or later is still owed.
 */
export function isPaidInstallment(date: Date, today: Date): boolean {
  return date.getTime() < today.getTime();
}

/** The installments already behind `today` and the ones still ahead, each in plan order. */
export function splitPaidInstallments(
  installments: Installment[],
  today: Date,
): { paid: Installment[]; upcoming: Installment[] } {
  return {
    paid: installments.filter((installment) => isPaidInstallment(installment.date, today)),
    upcoming: installments.filter((installment) => !isPaidInstallment(installment.date, today)),
  };
}

/**
 * One goal's share of a period's estimated goal funding, in the display
 * currency: what the period is assumed to put toward the goal at the goal's
 * current pace, because no confirmed check-in has said what it really will.
 * Only ever present on a period with no confirmed check-in, and only for a
 * goal the accounts' projected room let something be set aside for.
 */
/**
 * One charge the period already owes, as projectPeriods counted it into
 * `committed` (src/lib/data/afford.ts, loadScheduledCommitments): an
 * occurrence of a recurring item at what it costs the plan (wholeAmount), or
 * a confirmed check-in's GOAL row (no date). In the charge's own currency.
 * The breakdown under each period lists these; nothing sums them a second
 * time.
 */
export interface ScheduledPayment {
  /** The item's name, or the goal's; null for a goal row whose goal is gone. */
  name: string | null;
  date: Date | null;
  amount: number;
  currency: string;
  accountId: string | null;
  kind: "payment" | "contribution" | "goal";
  /** An estimated goal contribution (a period with no confirmed check-in), not a scheduled charge. */
  estimated: boolean;
  /** A payment of a plan recorded from Afford (RecurringItem.fromAfford). Absent reads as false. */
  fromAfford?: boolean;
}

/**
 * The paying account's money over the plan's dates, for the cash check (A1):
 * its ledger balance today and every flow expected between today and the
 * last payment - the pay each period is projected to bring it (on that
 * period's payday, less what of it already arrived) and every scheduled
 * charge still to leave it (outstandingCharge: posted ones are already in
 * the balance). Amounts in the account's currency, positive in, negative
 * out. Built by evaluateAffordRequest (src/lib/data/afford.ts); a verdict
 * built without one has no cash check, and its outcome is the plan's alone.
 */
export interface CashFlow {
  date: Date;
  amount: number;
  kind: "income" | "payment";
  name: string | null;
}

export interface CashPlan {
  accountId: string;
  currency: string;
  /** The ledger balance today (getAccountBalances), in the account's currency. */
  balance: number;
  flows: CashFlow[];
  /** The buffer kept on the account in each period, by period key (PeriodProjection.account.buffer); absent reads as 0. */
  bufferByPeriod: Record<string, number>;
}

/**
 * After a payment, until the account's next pay (fix 3): the balance path
 * from the day after the payment through `end` - the later of the end of
 * the payment's pay period and the next payday the account expects pay on
 * (inclusive; the period's end when no pay is expected within reach). In
 * the account's currency.
 */
export interface CashWindow {
  /** The last day the window covers. */
  end: Date;
  /** The next day pay is expected in the account after the payment; null when none is within reach. */
  nextPayday: Date | null;
  /** The scheduled charges and expected pay after the payment date, through `end`, in date order. */
  flows: CashFlow[];
  /** Scheduled charges in the window (positive). */
  payments: number;
  /** Pay expected in the window. */
  expectedPay: number;
  /** This purchase's own later payments in the window. */
  later: number;
  /** The lowest balance the account reaches from the payment date through `end` (before the buffer), and the first day it reaches it. */
  lowest: { date: Date; balance: number };
  /** The balance at the end of `end`. */
  endBalance: number;
}

/**
 * Can the account pay (A1, extended by fix 3)? Two tests, in the account's
 * currency:
 *   on its date  balance today + pay expected by then - charges due by then -
 *                this purchase's earlier payments - this payment - the
 *                account's buffer must stay at or above zero (`left`);
 *   afterwards   through the window (CashWindow), the balance - the payments
 *                still to come, the pay expected, the purchase's later
 *                payments - must never go below zero. Dipping below the
 *                buffer but not below zero is the middle outcome.
 */
export interface CashCheck {
  /** The payment date the on-date figures are taken at. */
  date: Date;
  balance: number;
  /** Pay expected to land after today and on or before `date`. */
  expectedPay: number;
  /** Scheduled charges still to leave the account on or before `date`. */
  payments: number;
  /** This purchase's earlier payments (before this one), in any period. */
  earlier: number;
  /** This payment (and any other of the purchase on the same date). */
  installment: number;
  buffer: number;
  /** balance + expectedPay - payments - earlier - installment - buffer: what the payment date leaves above the buffer. */
  left: number;
  /** The flows behind `expectedPay` and `payments`, in date order. */
  flows: CashFlow[];
  /** What happens after the payment, until the next pay. */
  window: CashWindow;
  /**
   *   ok     the date passes and the window never dips below the buffer
   *   dip    the date passes, but the window dips below the buffer (not below zero)
   *   short  the date leaves less than the buffer, or the window goes below zero
   */
  status: "ok" | "dip" | "short";
  /** status is not "short". */
  passes: boolean;
  /** For "short": the date it fails on and by how much (below the buffer on the payment date, below zero in the window); else 0 and `date`. */
  shortfall: number;
  shortDate: Date;
  /** For "dip": how far below the buffer the lowest point is; else 0. */
  belowBuffer: number;
}

/**
 * One payment period's outcome (A1):
 *   fits         the account can pay it and it fits the period's plan
 *   over_plan    the account can pay it, but it goes over the plan (K4's
 *                room, or the paying account's part of it) by `overPlan`,
 *                or the account's balance dips below its buffer before the
 *                next pay (the cash check's "dip") - the middle outcome
 *   cannot_pay   the account's projected balance on a payment date, less
 *                everything due by then and its buffer, goes negative - or,
 *                after it, the balance goes below zero before the next pay
 */
export type AffordOutcome = "fits" | "over_plan" | "cannot_pay";

/** Worst first: an outcome ranks above every one after it. */
const OUTCOME_RANK: Record<AffordOutcome, number> = { fits: 0, over_plan: 1, cannot_pay: 2 };

export function worseOutcome(a: AffordOutcome, b: AffordOutcome): AffordOutcome {
  return OUTCOME_RANK[a] >= OUTCOME_RANK[b] ? a : b;
}

/**
 * Where the payment's money comes from in the period's plan, in the display
 * currency: first the room left for the flexible budgets, then - for what
 * goes over it - the period's goal money, then its buffer; `beyond` is what
 * not even those hold. Taken in that order; every part 0 or more, and they
 * add up to the payment.
 */
export interface PlanSources {
  budgets: number;
  goals: number;
  buffer: number;
  beyond: number;
}

/** How far a period goes over its plan, and what the plan check says it is made of. */
export interface OverPlan {
  /** The larger of the two plan checks' shortfalls, in the display currency. */
  amount: number;
  currency: string;
  /** Which plan check is short by `amount`: the whole period's room, or the paying account's part of it. */
  check: "flexible" | "account";
  /** The period's carryover, counted in the room (display currency; 0 for a projected period). */
  carryover: number;
  sources: PlanSources;
}

/** Splits `payment` over the plan's room, goal money and buffer (PlanSources). */
export function planSources(payment: number, room: number, goals: number, buffer: number): PlanSources {
  let rest = round2(Math.max(0, payment));
  const budgets = round2(Math.min(rest, Math.max(0, room)));
  rest = round2(rest - budgets);
  const fromGoals = round2(Math.min(rest, Math.max(0, goals)));
  rest = round2(rest - fromGoals);
  const fromBuffer = round2(Math.min(rest, Math.max(0, buffer)));
  rest = round2(rest - fromBuffer);
  return { budgets, goals: fromGoals, buffer: fromBuffer, beyond: rest };
}

const CASH_STATUS_RANK: Record<CashCheck["status"], number> = { ok: 0, dip: 1, short: 2 };

/**
 * The cash check of every period the installments touch, keyed by period
 * key (CashCheck): each payment date judged on the date and through its
 * window; each period keeps its worst payment (short over dip over ok, then
 * the one with least to spare). Installment amounts are in `currency` and
 * converted to the account's.
 */
export function cashChecks(
  plan: CashPlan,
  installments: readonly Installment[],
  currency: string,
  rates: RateTable,
): Map<string, CashCheck> {
  const result = new Map<string, CashCheck>();
  const sorted = [...installments].sort((a, b) => a.date.getTime() - b.date.getTime() || a.index - b.index);
  const flows = [...plan.flows].sort((a, b) => a.date.getTime() - b.date.getTime());
  const own = sorted.map((installment) => ({ time: installment.date.getTime(), amount: round2(convert(installment.amount, currency, plan.currency, rates)) }));
  let paid = 0;
  for (let i = 0; i < sorted.length; i += 1) {
    const installment = sorted[i];
    const day = installment.date.getTime();
    // Payments of the purchase on the same day are taken together.
    let sameDay = own[i].amount;
    while (i + 1 < sorted.length && sorted[i + 1].date.getTime() === day) {
      i += 1;
      sameDay = round2(sameDay + own[i].amount);
    }
    const upTo = flows.filter((flow) => flow.date.getTime() <= day);
    const expectedPay = round2(upTo.filter((flow) => flow.amount > 0).reduce((sum, flow) => sum + flow.amount, 0));
    const payments = round2(-upTo.filter((flow) => flow.amount < 0).reduce((sum, flow) => sum + flow.amount, 0));
    const buffer = round2(plan.bufferByPeriod[installment.periodKey] ?? 0);
    const left = round2(plan.balance + expectedPay - payments - paid - sameDay - buffer);

    // The window: from the day after the payment to the later of its
    // period's end and the next payday with pay expected in the account.
    const periodEnd = periodForDate(installment.date).end.getTime();
    const nextPay = flows.find((flow) => flow.kind === "income" && flow.amount > 0 && flow.date.getTime() > day) ?? null;
    const end = nextPay && nextPay.date.getTime() > periodEnd ? nextPay.date.getTime() : periodEnd;
    const windowFlows = flows.filter((flow) => flow.date.getTime() > day && flow.date.getTime() <= end);
    const laterOwn = own.filter((payment) => payment.time > day && payment.time <= end);
    let running = round2(left + buffer);
    let lowest = { date: installment.date, balance: running };
    const days = [...new Set([...windowFlows.map((flow) => flow.date.getTime()), ...laterOwn.map((payment) => payment.time)])].sort((a, b) => a - b);
    for (const time of days) {
      const moved =
        windowFlows.filter((flow) => flow.date.getTime() === time).reduce((sum, flow) => sum + flow.amount, 0) -
        laterOwn.filter((payment) => payment.time === time).reduce((sum, payment) => sum + payment.amount, 0);
      running = round2(running + moved);
      if (running < lowest.balance) lowest = { date: new Date(time), balance: running };
    }
    const window: CashWindow = {
      end: startOfDay(new Date(end)),
      nextPayday: nextPay ? nextPay.date : null,
      flows: windowFlows,
      payments: round2(-windowFlows.filter((flow) => flow.amount < 0).reduce((sum, flow) => sum + flow.amount, 0)),
      expectedPay: round2(windowFlows.filter((flow) => flow.amount > 0).reduce((sum, flow) => sum + flow.amount, 0)),
      later: round2(laterOwn.reduce((sum, payment) => sum + payment.amount, 0)),
      lowest,
      endBalance: running,
    };
    const status: CashCheck["status"] = left < 0 || lowest.balance < 0 ? "short" : lowest.balance < buffer ? "dip" : "ok";
    const shortOnDate = left < 0;
    const check: CashCheck = {
      date: installment.date,
      balance: round2(plan.balance),
      expectedPay,
      payments,
      earlier: round2(paid),
      installment: sameDay,
      buffer,
      left,
      flows: upTo,
      window,
      status,
      passes: status !== "short",
      shortfall: status !== "short" ? 0 : shortOnDate ? round2(-left) : round2(-lowest.balance),
      shortDate: status === "short" && !shortOnDate ? lowest.date : installment.date,
      belowBuffer: status === "dip" ? round2(buffer - lowest.balance) : 0,
    };
    const current = result.get(installment.periodKey);
    const margin = (candidate: CashCheck) => Math.min(candidate.left, candidate.window.lowest.balance - candidate.buffer);
    if (
      !current ||
      CASH_STATUS_RANK[check.status] > CASH_STATUS_RANK[current.status] ||
      (CASH_STATUS_RANK[check.status] === CASH_STATUS_RANK[current.status] && margin(check) < margin(current))
    ) {
      result.set(installment.periodKey, check);
    }
    paid = round2(paid + sameDay);
  }
  return result;
}

/**
 * The largest equal payment, in `currency`, the account can pay (cashChecks
 * never "short": every date leaves the buffer, and no window goes below
 * zero), to the cent. The on-date room bounds it from above (at the k-th
 * payment, balance + pay - charges - buffer shared by the k payments up to
 * it); a search over the cents below that bound finds the largest that
 * passes, the windows included.
 */
export function largestPayablePayment(
  plan: CashPlan,
  installments: readonly Installment[],
  currency: string,
  rates: RateTable,
): number {
  if (installments.length === 0) return 0;
  const flows = [...plan.flows].sort((a, b) => a.date.getTime() - b.date.getTime());
  let limit = Infinity;
  for (const installment of installments) {
    const day = installment.date.getTime();
    const count = installments.filter((other) => other.date.getTime() <= day).length;
    const base =
      plan.balance +
      flows.filter((flow) => flow.date.getTime() <= day).reduce((sum, flow) => sum + flow.amount, 0) -
      (plan.bufferByPeriod[installment.periodKey] ?? 0);
    limit = Math.min(limit, convert(base / count, plan.currency, currency, rates));
  }
  if (!(limit > 0) || !Number.isFinite(limit)) return 0;
  const fits = (cents: number) =>
    [...cashChecks(plan, installments.map((installment) => ({ ...installment, amount: cents / 100 })), currency, rates).values()].every(
      (check) => check.passes,
    );
  // Rounding can make the bound itself a cent too generous: search 0..bound+1.
  let low = 0;
  let high = Math.floor(limit * 100 + 1e-6) + 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (fits(middle)) low = middle;
    else high = middle - 1;
  }
  return round2(low / 100);
}

export interface EstimatedGoalFunding {
  goalId: string;
  name: string;
  amount: number;
}

/**
 * The plan one dated goal's estimate came from, kept whole: planGoalFunding's
 * recommendation for the goal in a period with no confirmed check-in, against
 * the room each account has left there after its scheduled commitments, its
 * buffer and the goals ahead of this one. `pace` is what the goal's roadmap
 * asks of the period, recurring contributions included; `scheduled` the
 * goal's own recurring contributions in that period (already among its
 * scheduled commitments); `byHand` the rest, max(0, pace - scheduled) - what
 * the room is asked for. `recommended` is what the room could give (the
 * `estimatedGoals` figure when positive); `shortfall` the rest of `byHand` -
 * what Step 3 would report as "room couldn't cover", here for a period that
 * has not happened yet. Display currency throughout; each draw in its
 * account's own.
 */
export interface ProjectedGoalPlan {
  goalId: string;
  name: string;
  pace: number;
  scheduled: number;
  byHand: number;
  recommended: number;
  shortfall: number;
  draws: GoalFundingDraw[];
}

/**
 * Below this many comparable pay periods of income history, the income figure
 * is an average of too little to lean on - one paycheck, or two - and the
 * results page and the Recurring form's room check say so beside it. Three is
 * the smallest count where one unusual period (a late paycheck, a bonus) no
 * longer decides the average on its own: it moves it by a third at most.
 */
export const MIN_INCOME_HISTORY_PERIODS = 3;

/**
 * Where a period's essential fixed figure came from, the way the payday
 * check-in would fill its essential categories for that period:
 *   budget       every essential category has a budget already saved for the
 *                period (or a confirmed check-in's allocation for it)
 *   suggestion   at least one comes from getCategorySuggestions() - the last
 *                comparable budget, or average spending - carried from the
 *                most recent period whose history is known
 *   none         essential categories exist but nothing was ever budgeted or
 *                spent in them, so nothing is assumed; the copy says so
 *                rather than presenting 0 as a known figure
 *   unset        no category is marked essential fixed: nothing to project,
 *                and the period is exactly what it was before
 */
export type EssentialFixedBasis = "budget" | "suggestion" | "none" | "unset";

/** Everything a period's two checks need, as projected by src/lib/data/afford.ts. */
export interface PeriodProjection {
  period: PeriodInfo;
  /** A payday check-in is confirmed for this period, so its real GOAL rows (not an estimate) are in the commitments. */
  confirmed: boolean;
  /** The chosen account's own figures, in its own currency. */
  account: {
    accountId: string;
    name: string;
    currency: string;
    /** Comparable-period average of what this account received. */
    income: number;
    /**
     * What the active recurring items charged to this account owe in the
     * period, enumerated from their schedules - exact, never an average -
     * plus what the period puts toward goals from this account: the confirmed
     * check-in's GOAL rows when it has one, `estimatedGoalFunding` otherwise.
     */
    committed: number;
    /** defaultProtectedBuffer() over `income`. */
    buffer: number;
    /**
     * This account's share of the period's essential fixed spending
     * (`flexible.essentialFixed`), in its own currency: the check-in keeps
     * essential categories period-wide, with no account, so each account
     * carries them in proportion to its part of the period's projected
     * income - the money they are paid from. 0 when nothing is essential.
     */
    essentialFixed: number;
    /**
     * "confirmed" when the period's check-in is confirmed: `income` is the
     * paycheck it recorded for this account and `buffer` the buffer it kept
     * (K4). "none" when no comparable period had any income for this account
     * - the projection is then a floor, not an average.
     */
    basis: "average" | "none" | "confirmed";
    /**
     * How many comparable periods `income` is the average of: this account's
     * own, from its oldest paying period in the walk to the newest
     * (incomeProjection.periods). 0 when it has no regular pay in this half.
     */
    incomePeriods: number;
    /**
     * How `income` was learned from this account's paychecks
     * (src/lib/income-pattern.ts): which periods and deposits it read, with
     * what weight, which it moved back or counted at the usual pay, or that
     * the source stopped. Absent for a confirmed period (its income is the
     * check-in's) and on a hand-built projection.
     */
    incomeProjection?: AccountIncomeProjection;
    /**
     * The part of `committed` that is only an estimate: this account's share
     * of every dated goal's current pace, for a period with no confirmed
     * check-in (see `estimatedGoals`). 0 when the period has one - its real
     * GOAL rows are in `committed` instead - or nothing is being saved for.
     */
    estimatedGoalFunding: number;
    /**
     * The one-off income this account received in the period, less its
     * earmarked part (loadOneOffIncome): on top of `income`, with no buffer
     * kept on it (K4). Absent reads as 0.
     */
    oneOffIncome?: number;
    /**
     * For a period whose check-in is confirmed, this account's share of the
     * plan's carryover and reconciliation cap (flexible.carryover / cap), in
     * its own currency, shared by its part of the period's income - the same
     * rule as `essentialFixed` - so the account's plan check counts them the
     * way the all-accounts check does (A1). Absent reads as 0.
     */
    carryover?: number;
    cap?: number;
  };
  /** The whole period across every active account, in the display currency. */
  flexible: {
    currency: string;
    income: number;
    /** The period's one-off income (K4's oneOffIncome), every account's. Absent reads as 0. */
    oneOffIncome?: number;
    /** Every active recurring item's occurrences due in the period, whichever account (or none) funds it, plus the period's goal funding - confirmed or, failing that, estimated - like `account.committed`. */
    committed: number;
    /** Every income-receiving account's buffer, summed - the check-in's plannedBuffer. */
    buffer: number;
    /** The estimated part of `committed`: `estimatedGoals` summed. 0 for a period with a confirmed check-in. */
    estimatedGoalFunding: number;
    /** The essential fixed categories' figure for the period, what the check-in's Step 4 subtracts as essentialFixed - see `essentialFixedBasis`. */
    essentialFixed: number;
    /** The divisor behind `income` - the same one every account's average used (see account.incomePeriods). */
    incomePeriods: number;
    /** The recurring contributions' part of `committed` (the rest is subscriptions and goal funding). Absent reads as 0. */
    contributions?: number;
    /** The part of `committed` owed by plans recorded from Afford (fromAfford payments), among the subscriptions. Absent reads as 0. */
    affordPlans?: number;
    /** The goal funding part of `committed`: the confirmed GOAL rows, or the estimate. Absent reads as `estimatedGoalFunding`. */
    goalPlan?: number;
    /**
     * For a period whose check-in is confirmed, the carryover its plan counts
     * and its reconciliation cap (K4, src/lib/data/flexible-room.ts). A
     * projected period has neither: absent reads as 0.
     */
    carryover?: number;
    cap?: number;
    /**
     * For a period whose check-in is confirmed, the goal money that left it
     * outside its plan (S8, ConfirmedRoom.goalMoneyOutside): not in the room,
     * but no longer there to spend either, so the carryover and Afford's
     * "left to spend" take it off. Absent reads as 0.
     */
    goalMoneyOutside?: number;
  };
  /** Where `flexible.essentialFixed` came from, so the results page can say what was assumed. */
  essentialFixedBasis: EssentialFixedBasis;
  /**
   * What the period is estimated to put toward each dated goal, one entry per
   * goal with a positive amount, in the order the check-in funds them (oldest
   * goal first). Empty for a period with a confirmed check-in - its GOAL rows
   * are the real figure, and no estimate is added on top - and for a period
   * with nothing to estimate. An undated goal never appears: its roadmap
   * figure is a whole balance, not a pace, and cannot be repeated period
   * after period (see projectPeriods in src/lib/data/afford.ts). The results
   * page names each so the user can see that this much of the period's
   * commitments is not yet confirmed.
   */
  estimatedGoals: EstimatedGoalFunding[];
  /**
   * The plan behind `estimatedGoals`, one entry per dated goal in funding
   * order whether or not the room gave it anything - so a goal the room
   * could not fund at all, absent from `estimatedGoals`, is here with its
   * whole pace as shortfall. Empty exactly when `estimatedGoals` is empty for
   * want of anything to estimate: a period with a confirmed check-in, or no
   * dated goal to save for. Not read by the checks or the results page.
   */
  goalPlans: ProjectedGoalPlan[];
  /** The charges behind `committed`, one per occurrence or GOAL row (ScheduledPayment). Absent reads as none. */
  scheduled?: ScheduledPayment[];
  /**
   * Every active account's own figures, as `account` is for the chosen one -
   * the same loop computes them all, so `account` is one of these. Absent on
   * a hand-built projection.
   */
  accounts?: PeriodProjection["account"][];
  /**
   * How many comparable periods were looked at - up to HISTORY_PERIODS, fewer
   * when Settings' "count history from" date drops some of them (see
   * comparableHistory in src/lib/data/afford.ts). Not the divisor
   * (`flexible.incomePeriods` is): the results page reads it only to say how
   * far back an account with no income at all was checked.
   */
  historyPeriods: number;
}

export interface AccountCheck {
  accountId: string;
  name: string;
  currency: string;
  income: number;
  /** PeriodProjection.account.oneOffIncome; 0 when none. */
  oneOffIncome: number;
  /** This account's share of the confirmed plan's carryover - see PeriodProjection.account.carryover; 0 for a projected period. */
  carryover: number;
  /** ... and of its reconciliation cap; 0 for a projected period. */
  cap: number;
  committed: number;
  buffer: number;
  /** This account's share of the period's essential fixed spending - see PeriodProjection.account.essentialFixed. */
  essentialFixed: number;
  basis: "average" | "none" | "confirmed";
  /** The divisor behind `income` - see PeriodProjection.account.incomePeriods. */
  incomePeriods: number;
  /** The estimated part of `committed` - see PeriodProjection.account.estimatedGoalFunding. */
  estimatedGoalFunding: number;
  /**
   * Today's period only: the account's share of the budget spending so far
   * (K6), shared by its part of the period's income like essentialFixed;
   * null for any other period.
   */
  spent: number | null;
  /** Today's period only: the account's share of the goal money that left the period outside its plan (flexible.goalMoneyOutside); 0 otherwise. */
  goalMoneyOutside: number;
  /**
   * income + oneOffIncome + carryover - committed - essentialFixed - buffer - cap:
   * the account's part of the plan's room before this purchase. In today's
   * period the spending so far takes the place of the essential share
   * (spending already includes what essentials cost so far) and the goal
   * money outside the plan comes off, as "Left to spend" counts them.
   */
  headroomBefore: number;
  /** This purchase's installment(s) due in the period, in the account's currency. */
  installment: number;
  headroomAfter: number;
  passes: boolean;
  /** How far below its buffer the account would land - 0 when it stays above. */
  shortfall: number;
}

export interface FlexibleCheck {
  currency: string;
  income: number;
  /** PeriodProjection.flexible.oneOffIncome; 0 when none. */
  oneOffIncome: number;
  committed: number;
  buffer: number;
  /** The estimated part of `committed` - see PeriodProjection.flexible.estimatedGoalFunding. */
  estimatedGoalFunding: number;
  /** The essential fixed categories' figure - see PeriodProjection.flexible.essentialFixed. */
  essentialFixed: number;
  /** The divisor behind `income` - see PeriodProjection.flexible.incomePeriods. */
  incomePeriods: number;
  /** The confirmed plan's carryover and cap - see PeriodProjection.flexible; 0 for a projected period. */
  carryover: number;
  cap: number;
  /** See PeriodProjection.flexible.goalMoneyOutside; 0 for a projected period. */
  goalMoneyOutside: number;
  /** K4's `available` for the period (roomFromProjection), before any spending. */
  room: number;
  /** Today's period only: the budget spending so far (K6, display currency); null for any other period. */
  spent: number | null;
  /**
   * What the purchase is taken from: K4's `available` for a period ahead;
   * for today's period, what is left of the plan after the spending so far -
   * roomLeftAfterSpending, the "Left to spend this period" figure.
   */
  availableBefore: number;
  /** In the display currency. */
  installment: number;
  availableAfter: number;
  passes: boolean;
  shortfall: number;
}

export interface PeriodVerdict {
  key: string;
  period: PeriodInfo;
  /** PeriodProjection.confirmed as projected. */
  confirmed: boolean;
  /** Every installment of this purchase that lands in the period, in plan order. */
  installments: Installment[];
  /** Their sum, in the purchase's currency - what both checks subtract. */
  installmentTotal: number;
  account: AccountCheck;
  flexible: FlexibleCheck;
  /** PeriodProjection.estimatedGoals as projected: the goals whose pace both checks' commitments include as an estimate. */
  estimatedGoals: EstimatedGoalFunding[];
  /** PeriodProjection.essentialFixedBasis as projected. */
  essentialFixedBasis: EssentialFixedBasis;
  /** PeriodProjection.historyPeriods as projected. */
  historyPeriods: number;
  /** PeriodProjection.scheduled as projected: the charges behind both checks' `committed`. */
  scheduled: ScheduledPayment[];
  /**
   * How each active account's income was learned for the period (A2), for
   * "Paychecks the projection used": one entry per account the projection
   * carried (PeriodProjection.accounts, else the paying one). `projection`
   * is absent for a confirmed period.
   */
  incomeSources: { accountId: string; name: string; currency: string; income: number; projection?: AccountIncomeProjection }[];
  /** Both plan checks pass (the account's part of the plan and the whole period's room). */
  passes: boolean;
  /** Whether the account can pay the period's payments on their dates (A1); null when the verdict was built without a CashPlan. */
  cash: CashCheck | null;
  /** cannot_pay when the cash check fails, else over_plan when a plan check fails or the balance dips below the buffer before the next pay, else fits. */
  outcome: AffordOutcome;
  /** For a period that goes over its plan: by how much, and what the payment takes from. Null when the plan holds. */
  overPlan: OverPlan | null;
  /** The period's checks as short sums (src/lib/afford-breakdown.ts), the deciding one first. */
  breakdown: PeriodBreakdown;
}

/**
 * How many of the evaluated periods have a confirmed payday check-in: every
 * one, none, or a mix. The results page words its projection note from this,
 * so it never says no check-in exists for a period whose GOAL rows are counted.
 */
export function checkInCoverage(periods: ReadonlyArray<{ confirmed: boolean }>): "all" | "none" | "some" {
  const confirmed = periods.filter((period) => period.confirmed).length;
  if (periods.length > 0 && confirmed === periods.length) return "all";
  return confirmed === 0 ? "none" : "some";
}

export interface AffordVerdict {
  /** Every period fits (outcome "fits"). */
  viable: boolean;
  /** The worst period outcome: cannot_pay over over_plan over fits. */
  outcome: AffordOutcome;
  /** The purchase's currency, which every installment amount is in. */
  currency: string;
  /** The installments the periods below judge: the ones still ahead, plus - when the user chose to post the past ones - those dated before today in today's period. */
  installments: Installment[];
  /** Installments dated before today and judged nowhere: treated as already paid and never recorded (see isPaidInstallment), or - when the user chose to post them - posted into periods that have ended. */
  paidInstallments: Installment[];
  /** One per affected period, earliest first. */
  periods: PeriodVerdict[];
  /** The periods that do not fit (either plan check fails, or the cash check), earliest first. */
  failing: PeriodVerdict[];
  /**
   * The verdict in plain words (summarizeAfford): what is left to spend
   * after the purchase. Present on the verdict the results page shows
   * (evaluateAffordRequest); absent where only the checks are needed.
   */
  summary?: AffordSummary;
}

/**
 * Whether the results page gives essential fixed spending its own column and
 * per-period lines: only when at least one projected period assumes an amount
 * above zero. Otherwise every cell would read "-", so the page says once that
 * none are assumed instead.
 */
export function showsEssentialFixed(periods: { flexible: { essentialFixed: number } }[]): boolean {
  return periods.some((period) => period.flexible.essentialFixed > 0);
}

/** Sum of each period's installments, keyed by period; a period with none is absent. */
export function installmentTotalsByPeriod(installments: Installment[]): Map<string, number> {
  const totals = new Map<string, number>();
  for (const installment of installments) {
    totals.set(installment.periodKey, round2((totals.get(installment.periodKey) ?? 0) + installment.amount));
  }
  return totals;
}

/**
 * K4 (src/lib/flexible-room.ts) over one period's projection: "confirmed"
 * when its check-in is, its figures then being the confirmed ones (see
 * projectPeriods), "projected" otherwise. The goal funding - the confirmed
 * GOAL rows, or the estimate - is the goal plan; the rest of `committed` is
 * the period's commitments.
 */
export function roomFromProjection(projection: PeriodProjection): FlexibleRoom {
  const goalPlan = projection.flexible.goalPlan ?? projection.flexible.estimatedGoalFunding;
  const contributions = projection.flexible.contributions ?? 0;
  return flexibleRoomFrom(projection.confirmed ? "confirmed" : "projected", {
    income: projection.flexible.income,
    oneOffIncome: projection.flexible.oneOffIncome ?? 0,
    carryover: projection.flexible.carryover ?? 0,
    provisionalCarryover: 0,
    subscriptions: round2(projection.flexible.committed - goalPlan - contributions),
    contributions,
    goalPlan,
    essential: projection.flexible.essentialFixed,
    buffer: projection.flexible.buffer,
    cap: projection.flexible.cap ?? 0,
    cushion: 0,
  });
}

/**
 * An account's part of the period's plan before any purchase
 * (AccountCheck.headroomBefore): income + one-off income + its share of the
 * carryover - committed - essentialFixed - buffer - its share of the cap.
 * The carryover and cap shares are 0 for a projected period, as they are in
 * the all-accounts check (roomFromProjection).
 */
export function accountHeadroom(
  account: Pick<PeriodProjection["account"], "income" | "committed" | "essentialFixed" | "buffer" | "oneOffIncome" | "carryover" | "cap">,
): number {
  return round2(
    account.income +
      (account.oneOffIncome ?? 0) +
      (account.carryover ?? 0) -
      account.committed -
      account.essentialFixed -
      account.buffer -
      Math.max(0, account.cap ?? 0),
  );
}

/**
 * The paying account's part of the period's income (0-1), the share it
 * carries of period-wide figures - projectPeriods' rule for its essential
 * fixed share: its income over the period's, both in the display currency.
 * With no income anywhere it carries all of it.
 */
export function accountIncomeShare(
  projection: Pick<PeriodProjection, "account" | "flexible">,
  rates: RateTable,
): number {
  const total = projection.flexible.income;
  if (!(total > 0)) return 1;
  const own = convert(projection.account.income, projection.account.currency, projection.flexible.currency, rates);
  return Math.min(1, Math.max(0, own / total));
}

/**
 * Judges every affected period and the purchase as a whole. `projections`
 * must hold an entry for each period key the installments touch; a missing
 * one is a programming error rather than a shortfall, so it throws.
 */
export function evaluateAffordability(input: {
  /** The installments to judge; the caller has already set aside the ones judged nowhere. */
  installments: Installment[];
  currency: string;
  projections: Map<string, PeriodProjection>;
  rates: RateTable;
  /** Installments dated before today the caller set aside, carried on the verdict for the schedule; judged nowhere. */
  paidInstallments?: Installment[];
  /** The paying account's balance and flows for the cash check; absent, no cash check runs and the plan alone decides. */
  cash?: CashPlan;
  /**
   * Today's period and its budget spending so far (K6, display currency):
   * that period's plan checks take it off, as "Left to spend this period"
   * does. Absent (or another period's key): every period is judged on its
   * plan alone, as before.
   */
  spent?: { periodKey: string; total: number };
}): AffordVerdict {
  const { installments, currency, projections, rates, paidInstallments = [], cash: cashPlan, spent: spentSoFar } = input;
  const totals = installmentTotalsByPeriod(installments);
  const keys = [...totals.keys()].sort();
  const cash = cashPlan ? cashChecks(cashPlan, installments, currency, rates) : new Map<string, CashCheck>();

  const periods: PeriodVerdict[] = keys.map((key): Omit<PeriodVerdict, "breakdown"> => {
    const projection = projections.get(key);
    if (!projection) throw new Error(`No projection for period ${key}`);
    const installmentTotal = totals.get(key) ?? 0;
    const own = installments.filter((installment) => installment.periodKey === key);

    const accountInstallment = round2(
      convert(installmentTotal, currency, projection.account.currency, rates),
    );
    // Today's period: the spending so far and the goal money outside the
    // plan come off both checks; the account carries its income share.
    const spentHere = spentSoFar && spentSoFar.periodKey === key ? round2(spentSoFar.total) : null;
    const goalOutside = spentHere === null ? 0 : Math.max(0, projection.flexible.goalMoneyOutside ?? 0);
    const share = accountIncomeShare(projection, rates);
    const toAccount = (amount: number) =>
      round2(convert(amount * share, projection.flexible.currency, projection.account.currency, rates));
    const accountSpent = spentHere === null ? null : toAccount(spentHere);
    const accountGoalOutside = spentHere === null ? 0 : toAccount(goalOutside);
    const headroomBefore =
      accountSpent === null
        ? accountHeadroom(projection.account)
        : round2(accountHeadroom(projection.account) + projection.account.essentialFixed - accountSpent - accountGoalOutside);
    const headroomAfter = round2(headroomBefore - accountInstallment);
    const account: AccountCheck = {
      accountId: projection.account.accountId,
      name: projection.account.name,
      currency: projection.account.currency,
      income: projection.account.income,
      oneOffIncome: projection.account.oneOffIncome ?? 0,
      carryover: projection.account.carryover ?? 0,
      cap: Math.max(0, projection.account.cap ?? 0),
      committed: projection.account.committed,
      buffer: projection.account.buffer,
      essentialFixed: projection.account.essentialFixed,
      basis: projection.account.basis,
      incomePeriods: projection.account.incomePeriods,
      estimatedGoalFunding: projection.account.estimatedGoalFunding,
      spent: accountSpent,
      goalMoneyOutside: accountGoalOutside,
      headroomBefore,
      installment: accountInstallment,
      headroomAfter,
      passes: headroomAfter >= 0,
      shortfall: headroomAfter < 0 ? round2(-headroomAfter) : 0,
    };

    // K4 over the projection (roomFromProjection): for a period whose
    // check-in is confirmed, what it confirmed - the paycheck, its buffer,
    // carryover and cap - so the figure is the one the check-in and the
    // Dashboard show; for any other period, what history and the schedules
    // predict, with no carryover (it is chosen at check-in time) and no cap.
    const room = roomFromProjection(projection).available;
    const availableBefore =
      spentHere === null
        ? room
        : roomLeftAfterSpending(
            { essential: projection.flexible.essentialFixed, available: room, goalMoneyOutside: goalOutside },
            spentHere,
          );
    const flexibleInstallment = round2(
      convert(installmentTotal, currency, projection.flexible.currency, rates),
    );
    const availableAfter = round2(availableBefore - flexibleInstallment);
    const flexible: FlexibleCheck = {
      currency: projection.flexible.currency,
      income: projection.flexible.income,
      oneOffIncome: projection.flexible.oneOffIncome ?? 0,
      committed: projection.flexible.committed,
      buffer: projection.flexible.buffer,
      estimatedGoalFunding: projection.flexible.estimatedGoalFunding,
      essentialFixed: projection.flexible.essentialFixed,
      incomePeriods: projection.flexible.incomePeriods,
      carryover: projection.flexible.carryover ?? 0,
      cap: projection.flexible.cap ?? 0,
      goalMoneyOutside: projection.flexible.goalMoneyOutside ?? 0,
      room,
      spent: spentHere,
      availableBefore,
      installment: flexibleInstallment,
      availableAfter,
      passes: availableAfter >= 0,
      shortfall: availableAfter < 0 ? round2(-availableAfter) : 0,
    };

    const periodCash = cash.get(key) ?? null;
    const plans = account.passes && flexible.passes;
    let overPlan: OverPlan | null = null;
    if (!plans) {
      const accountShort = round2(convert(account.shortfall, account.currency, flexible.currency, rates));
      const check = flexible.shortfall >= accountShort ? "flexible" : "account";
      const goals = projection.flexible.goalPlan ?? projection.flexible.estimatedGoalFunding;
      overPlan = {
        amount: Math.max(flexible.shortfall, accountShort),
        currency: flexible.currency,
        check,
        carryover: flexible.carryover,
        sources:
          check === "flexible"
            ? planSources(flexibleInstallment, availableBefore, goals, flexible.buffer)
            : planSources(
                accountInstallment,
                headroomBefore,
                account.estimatedGoalFunding,
                account.buffer,
              ),
      };
      if (check === "account") {
        // The account check's sources are in the account's currency; the
        // over-plan figures are read in the display currency.
        const toDisplay = (amount: number) => round2(convert(amount, account.currency, flexible.currency, rates));
        overPlan.sources = {
          budgets: toDisplay(overPlan.sources.budgets),
          goals: toDisplay(overPlan.sources.goals),
          buffer: toDisplay(overPlan.sources.buffer),
          beyond: toDisplay(overPlan.sources.beyond),
        };
      }
    }
    const outcome: AffordOutcome =
      periodCash && !periodCash.passes ? "cannot_pay" : plans && periodCash?.status !== "dip" ? "fits" : "over_plan";

    return {
      key,
      period: projection.period,
      confirmed: projection.confirmed,
      installments: own,
      installmentTotal,
      account,
      flexible,
      estimatedGoals: projection.estimatedGoals,
      essentialFixedBasis: projection.essentialFixedBasis,
      historyPeriods: projection.historyPeriods,
      scheduled: projection.scheduled ?? [],
      incomeSources: (projection.accounts ?? [projection.account]).map((figure) => ({
        accountId: figure.accountId,
        name: figure.name,
        currency: figure.currency,
        income: figure.income,
        projection: figure.incomeProjection,
      })),
      passes: plans,
      cash: periodCash,
      outcome,
      overPlan,
    };
  }).map((period) => ({ ...period, breakdown: periodBreakdown(period, rates) }));

  const failing = periods.filter((period) => period.outcome !== "fits");
  return {
    viable: failing.length === 0,
    outcome: periods.reduce<AffordOutcome>((worst, period) => worseOutcome(worst, period.outcome), "fits"),
    currency,
    installments,
    paidInstallments,
    periods,
    failing,
  };
}


/** What is left of a period's room, split the way the Dashboard's "Recommended" splits it. */
export interface BudgetSplit {
  /** What stays with the period's budgets. */
  inBudgets: number;
  /** What the plan leaves in no budget (recommendationFor's unallocated), less the spending already taken from it. */
  noBudget: number;
}

/**
 * The verdict said in plain words, for the payment's first period: how much
 * is left to spend until the next check-in once the purchase is in, per day,
 * and from the paying account's own point of view. Every figure comes from
 * the verdict's own periods - nothing is projected a second time. Amounts in
 * the display currency unless a field says otherwise.
 */
export interface AffordSummary {
  /** The pay period the first payment lands in. */
  period: PeriodInfo;
  /** How many payments the plan has still ahead (the verdict's installments). */
  payments: number;
  /** "current" when it is today's period, "future" when it lies ahead (no spending yet). */
  timing: "current" | "future";
  /** K4's basis for that period's room: what its check-in confirmed, or the projection. */
  basis: FlexibleRoomBasis;
  currency: string;
  /** The days the figures are spread over: daysRemainingInPeriod, the Dashboard hero's count (the whole period when it lies ahead). */
  days: number;
  /** The first payment, and what it is in the paying account's currency at the rate the evaluation used (null when the two currencies are one). */
  firstPayment: { amount: number; currency: string; accountAmount: number; accountCurrency: string; rate: number | null };
  /** K6's budget spending so far in the period; null for a period that has not started. */
  spent: number | null;
  /**
   * The period's room (K4: essential budgets and the flexible room, less
   * goal money that left outside the plan) less `spent`, before and after
   * the purchase's payments in the period - roomLeftAfterSpending, the
   * carryover's own figure, not floored: below 0 is money spent over.
   */
  left: { before: number; after: number };
  /** `left` over `days`, to the cent. */
  perDay: { before: number; after: number };
  split: { before: BudgetSplit; after: BudgetSplit };
  /** The headline's "about" figures, in whole units rounded toward zero, so it never says there is more than there is. */
  about: { left: number; perDay: number };
  /** The paying account's ledger, in its own currency: before and after the payments due in the period, and the buffer kept there. Includes the cushion; assumes nothing else is spent. */
  account: { name: string; currency: string; balance: number; balanceAfter: number; buffer: number; payments: number };
  /** With payments in more than one period: the one left with the least room above the account's buffer after its payments. */
  tightest: { period: PeriodInfo; aboveBuffer: number; currency: string } | null;
  /** Not viable: the failing period that would be short the most, and by how much (the larger of its two checks, in the display currency). */
  shortfall: { period: PeriodInfo; amount: number; currency: string } | null;
  /** Not viable: the largest equal payment, in the purchase's currency, that fits the plan in every period (0 when none could). */
  largestFit: { amount: number; currency: string } | null;
  /** The verdict's worst outcome (AffordVerdict.outcome). */
  outcome: AffordOutcome;
  /** Goes over the plan: the period over it by the most, how much, and where the payment's money would come from. */
  overPlan: (OverPlan & { period: PeriodInfo }) | null;
  /**
   * Cannot pay: the first period the account would be short in, the date and
   * by how much (the account's currency). `when` says which test fails: on
   * the payment date (below its buffer), or after it (below zero before the
   * next pay).
   */
  cannotPay: { period: PeriodInfo; date: Date; amount: number; currency: string; cash: CashCheck; when: "date" | "after" } | null;
  /** Can pay, but the balance dips below the buffer before the next pay: the first such period, the day it is lowest, how low and how far below the buffer (account currency). */
  cashDip: { period: PeriodInfo; date: Date; balance: number; buffer: number; below: number; currency: string } | null;
  /** Not viable and a cash plan was given: the largest equal payment, in the purchase's currency, the account can pay on every date (0 when none). */
  largestPayable: { amount: number; currency: string } | null;
}

export interface AffordSummaryInputs {
  today: Date;
  rates: RateTable;
  /** The first payment's period's budget (periodBudgetFrom). */
  budget: Pick<PeriodBudget, "overallBudget" | "hasBudget" | "periodBudget">;
  /**
   * That period's budget spending so far (K6) and the part of it outside
   * budgets (spentOutsideBudgets). Read only when the period is today's;
   * null or ignored for one ahead.
   */
  spent: { total: number; outsideBudgets: number } | null;
  /** The paying account's ledger balance today, in its own currency (getAccountBalances). */
  balance: number;
  /** The cash plan the verdict was judged with, for largestPayable; absent leaves it null. */
  cash?: CashPlan;
}

/**
 * Splits `left` with the Dashboard's recommendationFor: the money the plan
 * leaves in no budget (unallocatedRoom), less what spending outside budgets
 * already took from it, never more than is left; the rest stays with the
 * budgets.
 */
function splitLeft(
  room: { essential: number; available: number },
  left: number,
  budget: AffordSummaryInputs["budget"],
  outsideBudgets: number,
): BudgetSplit {
  const recommended = recommendationFor(budget, {
    available: room.available,
    unallocated: unallocatedRoom(room, budget.periodBudget),
  });
  const noBudget = left > 0 ? Math.min(left, Math.max(0, round2((recommended?.unallocated ?? 0) - outsideBudgets))) : 0;
  return { inBudgets: round2(left - noBudget), noBudget: round2(noBudget) };
}

/** Whole units toward zero. */
function aboutAmount(amount: number): number {
  return Math.trunc(amount + (amount >= 0 ? 1e-9 : -1e-9)) || 0;
}

/**
 * The largest equal payment, in the purchase's currency, that would pass
 * both checks in every period: each period's room before the purchase
 * shared between the payments it holds, the smallest of them, floored to
 * the cent and stepped down until the checks' own rounding passes it.
 */
function largestFittingPayment(verdict: Pick<AffordVerdict, "currency" | "periods">, rates: RateTable): number {
  let limit = Infinity;
  for (const period of verdict.periods) {
    const count = period.installments.length;
    limit = Math.min(
      limit,
      convert(period.account.headroomBefore / count, period.account.currency, verdict.currency, rates),
      convert(period.flexible.availableBefore / count, period.flexible.currency, verdict.currency, rates),
    );
  }
  if (!(limit > 0) || !Number.isFinite(limit)) return 0;
  const fits = (amount: number) =>
    verdict.periods.every((period) => {
      const total = round2(amount * period.installments.length);
      return (
        round2(convert(total, verdict.currency, period.account.currency, rates)) <= period.account.headroomBefore &&
        round2(convert(total, verdict.currency, period.flexible.currency, rates)) <= period.flexible.availableBefore
      );
    });
  let amount = Math.floor(limit * 100 + 1e-6) / 100;
  while (amount > 0 && !fits(amount)) amount = round2(amount - 0.01);
  return Math.max(0, amount);
}

/**
 * The summary under the verdict (AffordSummary), from the verdict and the
 * few figures it does not hold: the period's budget, its spending so far and
 * the account's ledger balance. Pure; the loader is evaluateAffordRequest.
 */
export function summarizeAfford(verdict: AffordVerdict, inputs: AffordSummaryInputs): AffordSummary {
  const first = verdict.periods[0];
  if (!first) throw new Error("A verdict with no period has nothing to summarize");
  const timing = first.key === periodForDate(inputs.today).key ? "current" : "future";
  // The plan check already took today's spending off (evaluateAffordability's
  // `spent`): its figures are "left to spend" as they stand. Otherwise the
  // room is turned into it here, as before.
  const judgedWithSpending = first.flexible.spent !== null;
  const spent = judgedWithSpending ? first.flexible.spent : timing === "current" ? round2(inputs.spent?.total ?? 0) : null;
  const outsideBudgets = timing === "current" ? (inputs.spent?.outsideBudgets ?? 0) : 0;
  const days = Math.max(1, daysRemainingInPeriod(inputs.today, first.period));
  const room = { essential: first.flexible.essentialFixed, goalMoneyOutside: first.flexible.goalMoneyOutside };
  const left = judgedWithSpending
    ? { before: first.flexible.availableBefore, after: first.flexible.availableAfter }
    : {
        before: roomLeftAfterSpending({ ...room, available: first.flexible.availableBefore }, spent ?? 0),
        after: roomLeftAfterSpending({ ...room, available: first.flexible.availableAfter }, spent ?? 0),
      };
  const roomBefore = first.flexible.room;
  const roomAfter = round2(first.flexible.room - first.flexible.installment);

  const payment = verdict.installments[0];
  const accountCurrency = first.account.currency;
  const sameCurrency = verdict.currency === accountCurrency;

  let tightest: AffordSummary["tightest"] = null;
  if (verdict.periods.length > 1) {
    const period = verdict.periods.reduce((least, candidate) =>
      candidate.account.headroomAfter < least.account.headroomAfter ? candidate : least,
    );
    tightest = { period: period.period, aboveBuffer: period.account.headroomAfter, currency: period.account.currency };
  }

  let shortfall: AffordSummary["shortfall"] = null;
  let overPlan: AffordSummary["overPlan"] = null;
  let cannotPay: AffordSummary["cannotPay"] = null;
  let cashDip: AffordSummary["cashDip"] = null;
  for (const period of verdict.periods) {
    if (period.overPlan && (!overPlan || period.overPlan.amount > overPlan.amount)) overPlan = { ...period.overPlan, period: period.period };
    const cash = period.cash;
    if (!cannotPay && cash && !cash.passes) {
      cannotPay = {
        period: period.period,
        date: cash.shortDate,
        amount: cash.shortfall,
        currency: period.account.currency,
        cash,
        when: cash.left < 0 ? "date" : "after",
      };
    }
    if (!cashDip && cash && cash.status === "dip") {
      cashDip = {
        period: period.period,
        date: cash.window.lowest.date,
        balance: cash.window.lowest.balance,
        buffer: cash.buffer,
        below: cash.belowBuffer,
        currency: period.account.currency,
      };
    }
  }
  for (const period of verdict.failing) {
    if (!period.overPlan) continue;
    const amount = round2(
      Math.max(
        period.flexible.shortfall,
        convert(period.account.shortfall, period.account.currency, period.flexible.currency, inputs.rates),
      ),
    );
    if (!shortfall || amount > shortfall.amount) shortfall = { period: period.period, amount, currency: period.flexible.currency };
  }

  return {
    period: first.period,
    payments: verdict.installments.length,
    timing,
    basis: first.confirmed ? "confirmed" : "projected",
    currency: first.flexible.currency,
    days,
    firstPayment: {
      amount: payment.amount,
      currency: verdict.currency,
      accountAmount: round2(convert(payment.amount, verdict.currency, accountCurrency, inputs.rates)),
      accountCurrency,
      rate: sameCurrency ? null : convert(1, verdict.currency, accountCurrency, inputs.rates),
    },
    spent,
    left,
    perDay: { before: round2(left.before / days), after: round2(left.after / days) },
    split: {
      before: splitLeft({ essential: room.essential, available: roomBefore }, left.before, inputs.budget, outsideBudgets),
      after: splitLeft({ essential: room.essential, available: roomAfter }, left.after, inputs.budget, outsideBudgets),
    },
    about: { left: aboutAmount(left.after), perDay: aboutAmount(left.after / days) },
    account: {
      name: first.account.name,
      currency: accountCurrency,
      balance: round2(inputs.balance),
      balanceAfter: round2(inputs.balance - first.account.installment),
      buffer: first.account.buffer,
      payments: first.installments.length,
    },
    tightest,
    shortfall,
    largestFit: verdict.viable ? null : { amount: largestFittingPayment(verdict, inputs.rates), currency: verdict.currency },
    outcome: verdict.outcome,
    overPlan,
    cannotPay,
    cashDip,
    largestPayable:
      verdict.viable || !inputs.cash
        ? null
        : { amount: largestPayablePayment(inputs.cash, verdict.installments, verdict.currency, inputs.rates), currency: verdict.currency },
  };
}
