/**
 * The Recurring page's "Next pay periods" outlook: one pay period, all
 * accounts, in the display currency, as a short sum - what is expected in,
 * what is already spoken for, and what is left to spend - with each
 * account's own room above its buffer under it.
 *
 * Every figure is read from Afford's projection of the period
 * (projectPeriods in src/lib/data/afford.ts) through the same functions
 * Afford's checks use; nothing is computed a second way:
 *
 *   left to spend  roomFromProjection(projection).available - K4's available
 *                  for flexible categories, Afford's availableBefore
 *   subtotals      the room's own terms: recurring contributions, goal
 *                  funding (confirmed GOAL rows, or the estimate at the
 *                  current pace), and its subscriptions split into payments
 *                  recorded from Afford (flexible.affordPlans) and the rest,
 *                  so they add up to flexible.committed exactly
 *   each account   accountHeadroom over the account's own projection: the
 *                  account check's headroomBefore
 *
 * Database-free, so a client component can import its types.
 */
import { accountHeadroom, roomFromProjection, type PeriodProjection, type ScheduledPayment } from "@/lib/afford";
import { round2 } from "@/lib/money";
import type { PeriodInfo } from "@/lib/period";

export type OutlookLineKey =
  | "income"
  | "oneOff"
  | "carryover"
  | "payments"
  | "affordPlans"
  | "contributions"
  | "goals"
  | "essential"
  | "buffer"
  | "cap";

export interface OutlookLine {
  key: OutlookLineKey;
  /** +1 adds to what is left, -1 takes from it. */
  sign: 1 | -1;
  /** Never negative; `sign` carries the direction. */
  amount: number;
  /** What a subtotal expands to, each in its own currency, by date (undated last). Absent on a line that is not a subtotal. */
  items?: ScheduledPayment[];
  /** The goal funding is an estimate at the goals' current pace: the period has no confirmed check-in. */
  estimated?: boolean;
}

/** One account's own room above its buffer in the period, in its own currency (Afford's account check before any purchase). */
export interface OutlookAccount {
  accountId: string;
  name: string;
  currency: string;
  left: number;
}

export interface PeriodOutlook {
  key: string;
  period: PeriodInfo;
  /** The period's check-in is confirmed: income is what it recorded. */
  confirmed: boolean;
  /** The display currency, which every line is in. */
  currency: string;
  /** How many comparable periods the expected income averages (0: no income history). */
  incomePeriods: number;
  /** Top to bottom, in the order the sum is read. */
  lines: OutlookLine[];
  /** What is left to spend: the sum of `lines`, K4's available for flexible categories. */
  left: number;
  accounts: OutlookAccount[];
  /**
   * Today's period only: budget spending so far (K6, loadBudgetSpent), the
   * figure Afford's plan check and "Left to spend this period" take off the
   * room. Set by getPeriodOutlook for display; `left` stays the plan's room.
   */
  spentSoFar?: number;
}

/** The signed sum of `lines`, to the cent. */
export function outlookTotal(lines: readonly OutlookLine[]): number {
  return round2(lines.reduce((sum, line) => sum + line.sign * line.amount, 0));
}

/** The subtotals' part of the sum (payments, Afford plans, contributions, goals): flexible.committed. */
export function outlookCommitted(lines: readonly OutlookLine[]): number {
  return round2(
    lines
      .filter((line) => line.key === "payments" || line.key === "affordPlans" || line.key === "contributions" || line.key === "goals")
      .reduce((sum, line) => sum + line.amount, 0),
  );
}

function byDate(items: ScheduledPayment[]): ScheduledPayment[] {
  return [...items].sort((a, b) => (a.date?.getTime() ?? Infinity) - (b.date?.getTime() ?? Infinity));
}

/** One period of the outlook from its projection. */
export function periodOutlook(projection: PeriodProjection): PeriodOutlook {
  const room = roomFromProjection(projection);
  const flexible = projection.flexible;
  const scheduled = projection.scheduled ?? [];
  const affordPlans = round2(flexible.affordPlans ?? 0);
  // The room's subscriptions (committed less contributions and goal
  // funding), less the part Afford plans owe.
  const payments = round2(room.subscriptions - affordPlans);

  const goalItems: ScheduledPayment[] = [
    ...scheduled.filter((item) => item.kind === "goal"),
    ...projection.estimatedGoals.map((goal) => ({
      name: goal.name,
      date: null,
      amount: goal.amount,
      currency: flexible.currency,
      accountId: null,
      kind: "goal" as const,
      estimated: true,
    })),
  ];

  const lines: OutlookLine[] = [{ key: "income", sign: 1, amount: room.income }];
  if (room.oneOffIncome > 0) lines.push({ key: "oneOff", sign: 1, amount: room.oneOffIncome });
  if (room.carryover !== 0) lines.push({ key: "carryover", sign: room.carryover > 0 ? 1 : -1, amount: Math.abs(room.carryover) });
  lines.push({
    key: "payments",
    sign: -1,
    amount: payments,
    items: byDate(scheduled.filter((item) => item.kind === "payment" && !item.fromAfford)),
  });
  lines.push({
    key: "affordPlans",
    sign: -1,
    amount: affordPlans,
    items: byDate(scheduled.filter((item) => item.kind === "payment" && item.fromAfford)),
  });
  if (room.contributions !== 0) {
    lines.push({
      key: "contributions",
      sign: -1,
      amount: room.contributions,
      items: byDate(scheduled.filter((item) => item.kind === "contribution")),
    });
  }
  if (room.goalPlan !== 0) {
    lines.push({
      key: "goals",
      sign: -1,
      amount: room.goalPlan,
      items: goalItems,
      estimated: !projection.confirmed && flexible.estimatedGoalFunding > 0,
    });
  }
  if (room.essential !== 0) lines.push({ key: "essential", sign: -1, amount: room.essential });
  lines.push({ key: "buffer", sign: -1, amount: room.buffer });
  if (room.cap > 0) lines.push({ key: "cap", sign: -1, amount: room.cap });

  return {
    key: projection.period.key,
    period: projection.period,
    confirmed: projection.confirmed,
    currency: flexible.currency,
    incomePeriods: flexible.incomePeriods,
    lines,
    left: room.available,
    accounts: (projection.accounts ?? [projection.account]).map((account) => ({
      accountId: account.accountId,
      name: account.name,
      currency: account.currency,
      left: accountHeadroom(account),
    })),
  };
}
