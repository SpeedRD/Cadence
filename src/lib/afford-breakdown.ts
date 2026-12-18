/**
 * One pay period's Afford checks as a short sum - income, what is already
 * scheduled, the purchase, the protected buffer, and what is left - for the
 * results page and the From Afford badge on the Recurring page.
 *
 * Every figure is read from the period's verdict (evaluateAffordability in
 * src/lib/afford.ts); nothing is computed a second way. The lines are the
 * check's own terms, so they add up to its figure exactly:
 *
 *   account   income + oneOff + carryover - committed - essentialFixed - buffer - cap
 *             = headroomBefore, less the installment = headroomAfter (the
 *             account's currency; carryover and cap are its shares, A1)
 *   cash      balance + expected pay - payments due - earlier payments of
 *             this purchase - this payment - buffer = left on the tightest
 *             payment date (the account's currency, A1); then, through the
 *             end of that period and the account's next pay, the lowest
 *             balance it reaches (CashWindow)
 *   flexible  income + oneOff + carryover - committed - essentialFixed - buffer - cap
 *             = availableBefore (K4), less the installment = availableAfter
 *             (the display currency)
 *
 * In today's pay period both plan checks replace the essential line with
 * the budget spending so far ("spent", which already holds what essentials
 * cost so far) and take off the goal money that left outside the plan
 * ("goalOutside"): the sum is then "Left to spend this period". The
 * "spent" line is always shown there, 0 included, so the sum says that the
 * period is judged on its spending.
 *
 * A line that is 0 and not one of the always-shown four (income, scheduled,
 * buffer, purchase) is left out: one-off income, essential fixed spending,
 * carryover and the reconciliation cap appear only when they take part.
 */
import { convert, type RateTable } from "@/lib/currency";
import { round2 } from "@/lib/money";
import type { PeriodInfo } from "@/lib/period";

import type { AffordVerdict, CashCheck, PeriodVerdict, ScheduledPayment } from "@/lib/afford";

export type BreakdownCheck = "account" | "flexible";

export type BreakdownLineKey =
  | "income"
  | "oneOff"
  | "carryover"
  | "scheduled"
  | "essential"
  | "purchase"
  | "buffer"
  | "cap"
  | "balance"
  | "expectedPay"
  | "earlier"
  | "spent"
  | "goalOutside";

export interface BreakdownLine {
  key: BreakdownLineKey;
  /** +1 adds to what is left, -1 takes from it. */
  sign: 1 | -1;
  /** Never negative; `sign` carries the direction. */
  amount: number;
}

export interface CheckBreakdown {
  check: BreakdownCheck;
  /** The check's own currency: the paying account's for "account", the display currency for "flexible". */
  currency: string;
  /** The paying account's name (both checks carry it, so the other-check line can name it). */
  accountName: string;
  /** The period's check-in is confirmed: income is the paycheck it recorded, the buffer the one it kept. */
  confirmed: boolean;
  /** Where the account's income came from (AccountCheck.basis); the flexible check reads it only through `confirmed`. */
  incomeBasis: "average" | "none" | "confirmed";
  /** Top to bottom, in the order the sum is read. */
  lines: BreakdownLine[];
  /** What the "scheduled" line expands to, in each charge's own currency. */
  scheduled: ScheduledPayment[];
  /** What is left before the purchase's payments in the period (headroomBefore / availableBefore). */
  before: number;
  /** ... and after them (headroomAfter / availableAfter): the sum of `lines`. */
  after: number;
  passes: boolean;
  shortfall: number;
}

export interface PeriodBreakdown {
  key: string;
  period: PeriodInfo;
  /** The plan check that decides the period's verdict, shown as the sum. */
  deciding: CheckBreakdown;
  /** The other plan check, shown as one line under it. */
  other: CheckBreakdown;
  /** Whether the account can pay on the date (A1), as a sum; null when the verdict had no cash plan. */
  cash: CashBreakdown | null;
}

/** The cash check as a sum (CashCheck in src/lib/afford.ts), in the account's currency. */
export interface CashBreakdown {
  currency: string;
  accountName: string;
  /** The payment date the on-date figures are taken at. */
  date: Date;
  lines: BreakdownLine[];
  /** The flows behind "expectedPay" and "scheduled". */
  flows: CashCheck["flows"];
  /** What the payment date leaves above the buffer. */
  left: number;
  buffer: number;
  /** After the payment, to the end of its period and the next pay (CashWindow). */
  window: CashCheck["window"];
  status: CashCheck["status"];
  passes: boolean;
  shortfall: number;
  shortDate: Date;
  belowBuffer: number;
}

/** The period's cash check as a sum; null when it has none. */
export function cashBreakdown(period: Pick<PeriodVerdict, "cash" | "account">): CashBreakdown | null {
  const cash = period.cash;
  if (!cash) return null;
  const lines: BreakdownLine[] = [{ key: "balance", sign: cash.balance >= 0 ? 1 : -1, amount: Math.abs(cash.balance) }];
  if (cash.expectedPay > 0) lines.push({ key: "expectedPay", sign: 1, amount: cash.expectedPay });
  if (cash.payments > 0) lines.push({ key: "scheduled", sign: -1, amount: cash.payments });
  if (cash.earlier > 0) lines.push({ key: "earlier", sign: -1, amount: cash.earlier });
  lines.push({ key: "purchase", sign: -1, amount: cash.installment });
  lines.push({ key: "buffer", sign: -1, amount: cash.buffer });
  return {
    currency: period.account.currency,
    accountName: period.account.name,
    date: cash.date,
    lines,
    flows: cash.flows,
    left: cash.left,
    buffer: cash.buffer,
    window: cash.window,
    status: cash.status,
    passes: cash.passes,
    shortfall: cash.shortfall,
    shortDate: cash.shortDate,
    belowBuffer: cash.belowBuffer,
  };
}

/** The signed sum of `lines`, to the cent - what the harness compares with the check's own figure. */
export function breakdownTotal(lines: readonly BreakdownLine[]): number {
  return round2(lines.reduce((sum, line) => sum + line.sign * line.amount, 0));
}

/**
 * Options for a plan that is already recorded (the From Afford re-check):
 * its payments in the period are then among what is scheduled, not a
 * purchase being considered, so they join the scheduled line (and its list,
 * under `planName`) and no purchase line is shown. `before` is then the
 * figure with them in, the same as `after`.
 */
export interface BreakdownOptions {
  recorded?: { planName: string; currency: string };
}

/** One check of `period` as a sum. */
export function checkBreakdown(period: PeriodVerdict, check: BreakdownCheck, options: BreakdownOptions = {}): CheckBreakdown {
  const { account, flexible } = period;
  const recorded = options.recorded;
  const own: ScheduledPayment[] =
    check === "account"
      ? period.scheduled.filter((payment) => payment.accountId === account.accountId)
      : [...period.scheduled];
  if (check === "account" && account.estimatedGoalFunding > 0) {
    own.push({ name: null, date: null, amount: account.estimatedGoalFunding, currency: account.currency, accountId: account.accountId, kind: "goal", estimated: true });
  }
  if (check === "flexible") {
    for (const goal of period.estimatedGoals) {
      own.push({ name: goal.name, date: null, amount: goal.amount, currency: flexible.currency, accountId: null, kind: "goal", estimated: true });
    }
  }
  if (recorded) {
    for (const installment of period.installments) {
      own.push({ name: recorded.planName, date: installment.date, amount: installment.amount, currency: recorded.currency, accountId: account.accountId, kind: "payment", estimated: false });
    }
  }
  own.sort((a, b) => (a.date?.getTime() ?? Infinity) - (b.date?.getTime() ?? Infinity));

  const figures =
    check === "account"
      ? {
          currency: account.currency,
          income: account.income,
          oneOff: account.oneOffIncome ?? 0,
          carryover: account.carryover ?? 0,
          committed: account.committed,
          essential: account.essentialFixed,
          buffer: account.buffer,
          cap: Math.max(0, account.cap ?? 0),
          spent: account.spent,
          goalOutside: account.goalMoneyOutside,
          installment: account.installment,
          before: account.headroomBefore,
          after: account.headroomAfter,
          passes: account.passes,
          shortfall: account.shortfall,
        }
      : {
          currency: flexible.currency,
          income: flexible.income,
          oneOff: flexible.oneOffIncome ?? 0,
          carryover: flexible.carryover,
          committed: flexible.committed,
          essential: flexible.essentialFixed,
          buffer: flexible.buffer,
          cap: Math.max(0, flexible.cap),
          spent: flexible.spent,
          goalOutside: flexible.spent === null ? 0 : Math.max(0, flexible.goalMoneyOutside),
          installment: flexible.installment,
          before: flexible.availableBefore,
          after: flexible.availableAfter,
          passes: flexible.passes,
          shortfall: flexible.shortfall,
        };

  const lines: BreakdownLine[] = [{ key: "income", sign: 1, amount: figures.income }];
  if (figures.oneOff > 0) lines.push({ key: "oneOff", sign: 1, amount: figures.oneOff });
  if (figures.carryover !== 0) lines.push({ key: "carryover", sign: figures.carryover > 0 ? 1 : -1, amount: Math.abs(figures.carryover) });
  lines.push({ key: "scheduled", sign: -1, amount: recorded ? round2(figures.committed + figures.installment) : figures.committed });
  if (figures.spent !== null) {
    lines.push({ key: "spent", sign: figures.spent >= 0 ? -1 : 1, amount: Math.abs(figures.spent) });
    if (figures.goalOutside > 0) lines.push({ key: "goalOutside", sign: -1, amount: figures.goalOutside });
  } else if (figures.essential !== 0) {
    lines.push({ key: "essential", sign: -1, amount: figures.essential });
  }
  if (!recorded) lines.push({ key: "purchase", sign: -1, amount: figures.installment });
  lines.push({ key: "buffer", sign: -1, amount: figures.buffer });
  if (figures.cap > 0) lines.push({ key: "cap", sign: -1, amount: figures.cap });

  return {
    check,
    currency: figures.currency,
    accountName: account.name,
    confirmed: period.confirmed,
    incomeBasis: account.basis,
    lines,
    scheduled: own,
    before: recorded ? figures.after : figures.before,
    after: figures.after,
    passes: figures.passes,
    shortfall: figures.shortfall,
  };
}

/**
 * Which check decides the period's verdict: the one that fails; when both
 * do, the one short by more (compared in the display currency, as the
 * summary's shortfall is); when neither does, the one with less to spare
 * after the purchase. Ties go to the account.
 */
export function decidingCheck(period: PeriodVerdict, rates: RateTable): BreakdownCheck {
  const { account, flexible } = period;
  if (!account.passes && flexible.passes) return "account";
  if (account.passes && !flexible.passes) return "flexible";
  const accountAfter = convert(account.headroomAfter, account.currency, flexible.currency, rates);
  return flexible.availableAfter < accountAfter ? "flexible" : "account";
}

/** Both checks of `period` as sums, the deciding one first (`check` overrides the choice, so a badge's breakdown shows the check the badge reports). */
export function periodBreakdown(
  period: Omit<PeriodVerdict, "breakdown">,
  rates: RateTable,
  check?: BreakdownCheck,
  options: BreakdownOptions = {},
): PeriodBreakdown {
  const full = period as PeriodVerdict;
  const deciding = check ?? decidingCheck(full, rates);
  return {
    key: period.key,
    period: period.period,
    deciding: checkBreakdown(full, deciding, options),
    other: checkBreakdown(full, deciding === "account" ? "flexible" : "account", options),
    cash: options.recorded ? null : cashBreakdown(full),
  };
}

/**
 * The breakdown behind a recorded plan's badge on the Recurring page, from
 * the re-check's own verdict: the period and check the badge reports
 * (summarizeAffordViability - the first failing period, the account check
 * when it fails there, else all accounts), or, while the plan is on track,
 * the period with the least to spare by its deciding check, compared in the
 * display currency. The plan's payments count among what is scheduled.
 */
export function recordedPlanBreakdown(
  verdict: Pick<AffordVerdict, "periods" | "failing" | "currency">,
  planName: string,
  rates: RateTable,
): PeriodBreakdown | null {
  const options: BreakdownOptions = { recorded: { planName, currency: verdict.currency } };
  const failing = verdict.failing[0];
  if (failing) return periodBreakdown(failing, rates, failing.account.passes ? "flexible" : "account", options);
  let tightest: { period: PeriodVerdict; margin: number } | null = null;
  for (const period of verdict.periods) {
    const check = decidingCheck(period, rates);
    const margin =
      check === "account"
        ? convert(period.account.headroomAfter, period.account.currency, period.flexible.currency, rates)
        : period.flexible.availableAfter;
    if (!tightest || margin < tightest.margin) tightest = { period, margin };
  }
  return tightest ? periodBreakdown(tightest.period, rates, undefined, options) : null;
}
