/**
 * Loads each goal's period plan (src/lib/goal-plan.ts) for a set of pay
 * periods: the goals and their contributions, the periods' commitments (K2,
 * src/lib/data/period-commitments.ts) for what recurring contributions put in,
 * and the periods' confirmed check-ins for what was planned. Every goal reader
 * goes through here - the Goals pages and card, the check-in, the Inbox, the
 * forecast, Afford's estimate and the debt comparator - so a goal's pace,
 * scheduled funding, planned and contributed amounts are one computation.
 */
import { convert } from "@/lib/currency";
import {
  goalPeriodFigures,
  goalRoadmapAmount,
  contributionWindow,
  pacePeriodFor,
  reachedBy,
  type GoalPeriodFigures,
} from "@/lib/goal-plan";
import { savedFromContributions } from "@/lib/goals";
import { num, round2 } from "@/lib/money";
import {
  fundingPeriodFor,
  goalWindow,
  periodClock,
  periodsRemaining,
  type PayLanded,
  type PeriodClock,
  type PeriodInfo,
} from "@/lib/period";
import {
  outstanding,
  outstandingAmount,
  sumOccurrences,
  whole,
  wholeAmount,
  type CommitmentOccurrence,
} from "@/lib/period-commitments";
import { prisma } from "@/lib/prisma";
import { MANUAL_CONTRIBUTION_EXTERNAL_ID_PREFIX, manualContributionIdFromTransaction } from "@/lib/transactions";

import { loadCommitments } from "@/lib/data/period-commitments";
import { loadPayLanded } from "@/lib/data/pay-landed";

import type { AppContext } from "@/lib/data/context";

/** The keys of the periods a dated goal's pace is spread over from `paceStart` (goalWindow). */
function goalWindowKeys(paceStart: Date, targetDate: Date): Set<string> {
  return new Set(goalWindow(paceStart, targetDate).map((period) => period.key));
}

/** One goal's plan for one period. Figures are in the display currency unless named native. */
export interface GoalPeriodPlan extends GoalPeriodFigures {
  goalId: string;
  name: string;
  /** The goal's own stored currency. */
  currency: string;
  targetDate: Date | null;
  achievedAt: Date | null;
  /** Still being saved for: not reached, and something left to save (live). */
  open: boolean;
  period: PeriodInfo;
  /**
   * Periods whose pay lands by the target date, counted from the pace
   * period (periodsRemaining); 0 when the target is already behind
   * it, and the pace then asks the whole remainder. Null without a target date.
   */
  periodsLeft: number | null;
  /** `pace` and `byHand` in the goal's own currency, from the same figures. */
  nativePace: number;
  nativeByHand: number;
  /**
   * What is left to save once every contribution dated before the period's
   * funding window closes is counted - `contributed` included, dated ahead
   * of today or not: the balance on the same basis as `contributed`, so a
   * payment dated inside the window counts once in both (the debt
   * comparator's period 1).
   */
  remainingAfterPeriod: number;
}

export type GoalRow = Awaited<ReturnType<typeof loadGoalRows>>[number];

function loadGoalRows() {
  // listGoals' order - reached goals by when, then the rest oldest first -
  // which is also the order the check-in funds the open ones in.
  return prisma.goal.findMany({
    select: {
      id: true,
      name: true,
      currency: true,
      targetAmount: true,
      savedAmount: true,
      targetDate: true,
      achievedAt: true,
      contributions: { select: { amount: true, currency: true, date: true } },
    },
    orderBy: [{ achievedAt: "asc" }, { createdAt: "asc" }],
  });
}

/**
 * Every goal's plan for every period in `periods`, keyed by period key, each
 * list in the goals' order. `commitments` may be passed when the caller has
 * already loaded the same periods' commitments (Afford does), so they are
 * not enumerated twice.
 */
export async function loadGoalPeriodPlans(
  periods: readonly PeriodInfo[],
  context: Pick<AppContext, "today" | "rates" | "displayCurrency">,
  options: { commitments?: Map<string, CommitmentOccurrence[]> } = {},
): Promise<Map<string, GoalPeriodPlan[]>> {
  const result = new Map<string, GoalPeriodPlan[]>();
  if (periods.length === 0) return result;
  const clock = periodClock(context.today);
  const [goals, commitments, checkins, payLanded] = await Promise.all([
    loadGoalRows(),
    options.commitments ?? loadCommitments(periods, context),
    prisma.paydayCheckin.findMany({
      where: {
        status: "CONFIRMED",
        OR: periods.map((period) => ({ year: period.year, month: period.month, period: period.period })),
      },
      select: {
        year: true,
        month: true,
        period: true,
        allocations: {
          where: { type: "GOAL", goalId: { not: null } },
          select: { goalId: true, plannedAmount: true, recommendedAmount: true, currency: true },
        },
      },
    }),
    // When each period's pay landed, which opens its contribution window
    // (the plan period's too: a later period is paced from it).
    loadPayLanded([...periods, clock.plan], context),
  ]);

  for (const period of periods) {
    const checkin = checkins.find(
      (row) => row.year === period.year && row.month === period.month && row.period === period.period,
    );
    const occurrences = commitments.get(period.key) ?? [];
    result.set(
      period.key,
      goals.map((goal) => goalPeriodPlan(goal, period, clock, { occurrences, allocations: checkin?.allocations ?? null, payLanded }, context)),
    );
  }
  return result;
}

/**
 * K3's goalPeriodPlan: one goal's plan for one period, as of the clock's
 * day, from the period's commitments (K2), its confirmed check-in's GOAL
 * rows (null when the period is not confirmed) and when each period's pay
 * landed (loadPayLanded, for its contribution window). loadGoalPeriodPlans() loads
 * those inputs once for every goal and period and calls this for each pair.
 */
export function goalPeriodPlan(
  goal: GoalRow,
  period: PeriodInfo,
  clock: PeriodClock,
  inputs: {
    occurrences: readonly CommitmentOccurrence[];
    allocations: { goalId: string | null; plannedAmount: unknown; recommendedAmount: unknown; currency: string }[] | null;
    /** When each period's pay landed (loadPayLanded), for its contribution window. */
    payLanded: PayLanded;
  },
  context: Pick<AppContext, "rates" | "displayCurrency">,
): GoalPeriodPlan {
  const { occurrences, allocations, payLanded } = inputs;
  const toDisplay = (amount: number, currency: string) => convert(amount, currency, context.displayCurrency, context.rates);
  const target = num(goal.targetAmount);
  const pacePeriod = pacePeriodFor(period, clock.plan);
  const paceWindow = contributionWindow(pacePeriod, payLanded);
  const paceFrom = paceWindow.from;
  const window = contributionWindow(period, payLanded);
  // Saved as every page shows it (Goal.savedAmount, the cached sum of the
  // contributions), less what is dated in or after the pace period's funding
  // window.
  const savedBefore = round2(
    num(goal.savedAmount) -
      savedFromContributions(
        goal.contributions.filter((contribution) => contribution.date.getTime() >= paceFrom.getTime()),
        goal.currency,
        context.rates,
      ),
  );
  // Money already dated ahead inside the goal's window - in a period after
  // the one being paced, up to the last one its pace is spread over - is
  // committed to the goal: the pace asks only for what it leaves. Read for
  // the plan period's pace (which later periods are asked too); an earlier
  // period's pace stays what it was on its own payday. It shows apart in
  // `saved` until its day comes, as before.
  const committedAhead =
    pacePeriod.key === clock.plan.key
      ? savedFromContributions(
          goal.contributions.filter((contribution) => {
            if (contribution.date.getTime() < paceWindow.until.getTime()) return false;
            if (!goal.targetDate) return true;
            return goalWindowKeys(pacePeriod.start, goal.targetDate).has(fundingPeriodFor(contribution.date, payLanded).key);
          }),
          goal.currency,
          context.rates,
        )
      : 0;
  const savedToDate = round2(
    num(goal.savedAmount) -
      savedFromContributions(
        goal.contributions.filter((contribution) => contribution.date.getTime() > clock.today.getTime()),
        goal.currency,
        context.rates,
      ),
  );
  const savedThroughWindow = round2(
    num(goal.savedAmount) -
      savedFromContributions(
        goal.contributions.filter((contribution) => contribution.date.getTime() >= window.until.getTime()),
        goal.currency,
        context.rates,
      ),
  );
  const contributedNative = savedFromContributions(
    goal.contributions.filter(
      (contribution) =>
        contribution.date.getTime() >= window.from.getTime() && contribution.date.getTime() < window.until.getTime(),
    ),
    goal.currency,
    context.rates,
  );
  // One path for both currencies: the pace is the goal's remainder on the
  // pace period's payday, converted before it is divided, so the display
  // figure is never a rounded native figure converted again.
  const counted = round2(savedBefore + committedAhead);
  const pace = goalRoadmapAmount(
    { target: toDisplay(target, goal.currency), savedBefore: toDisplay(counted, goal.currency), targetDate: goal.targetDate },
    pacePeriod.start,
  );
  const nativePace = goalRoadmapAmount({ target, savedBefore: counted, targetDate: goal.targetDate }, pacePeriod.start);

  const mine = occurrences.filter((occurrence) => occurrence.kind === "CONTRIBUTION" && occurrence.goalId === goal.id);
  const scheduled = round2(sumOccurrences(whole(mine), context.displayCurrency, context.rates, wholeAmount));
  const nativeScheduled = round2(sumOccurrences(whole(mine), goal.currency, context.rates, wholeAmount));
  const outstandingScheduled = round2(
    sumOccurrences(outstanding(mine), context.displayCurrency, context.rates, outstandingAmount),
  );

  // Each GOAL row summed into the display currency, rounded as each lands -
  // the fold the goal pages always ran. A confirmed period with no row for
  // the goal planned 0 for it.
  let planned: number | null = null;
  let recommended: number | null = null;
  // The same rows in the goal's own currency, unrounded, for the
  // follow-through statement (judged there, see followThroughShortfall).
  let nativePlanned: number | null = null;
  if (allocations) {
    planned = 0;
    recommended = 0;
    nativePlanned = 0;
    for (const allocation of allocations) {
      if (allocation.goalId !== goal.id) continue;
      planned = round2(planned + toDisplay(num(allocation.plannedAmount as never), allocation.currency));
      recommended = round2(recommended + toDisplay(num(allocation.recommendedAmount as never), allocation.currency));
      nativePlanned += convert(num(allocation.plannedAmount as never), allocation.currency, goal.currency, context.rates);
    }
  }

  const figures = goalPeriodFigures({
    pace,
    scheduled,
    outstandingScheduled,
    planned,
    recommended,
    contributed: round2(toDisplay(contributedNative, goal.currency)),
    native: {
      planned: nativePlanned,
      scheduled: sumOccurrences(whole(mine), goal.currency, context.rates, wholeAmount),
      outstandingScheduled: sumOccurrences(outstanding(mine), goal.currency, context.rates, outstandingAmount),
      contributed: contributedNative,
    },
  });
  return {
    ...figures,
    goalId: goal.id,
    name: goal.name,
    currency: goal.currency,
    targetDate: goal.targetDate,
    achievedAt: goal.achievedAt,
    // Left to fund as of today, like every page's "still to go": a contribution
    // dated ahead is in the cached total but has not been saved yet.
    open: !goal.achievedAt && round2(target - savedToDate) > 0,
    period,
    periodsLeft: goal.targetDate ? periodsRemaining(pacePeriod.start, goal.targetDate) : null,
    nativePace,
    nativeByHand: round2(Math.max(0, nativePace - nativeScheduled)),
    remainingAfterPeriod: round2(toDisplay(Math.max(0, round2(target - savedThroughWindow)), goal.currency)),
  };
}

/** loadGoalPeriodPlans() for one period. */
export async function goalPeriodPlans(
  period: PeriodInfo,
  context: Pick<AppContext, "today" | "rates" | "displayCurrency">,
): Promise<GoalPeriodPlan[]> {
  return (await loadGoalPeriodPlans([period], context)).get(period.key) ?? [];
}

/** What a period's confirmed GOAL rows still hold (heldGoalRows), with what goal money moved by hand in its funding window. */
export interface GoalPlanHolds {
  /** Per goal (or `row:<transaction id>` when the contribution is gone), the hand-logged contributions' own expenses no commitment counts, display currency. */
  movedByHand: Map<string, number>;
  /** Whether the goal had reached its target by the period's last day (reachedBy). */
  reached: (goalId: string) => boolean;
}

/**
 * For each period, the goal money moved by hand in its funding window and
 * which goals were reached by its end - what heldGoalRows needs to say what
 * a confirmed plan's GOAL rows still hold. The money is the hand-logged
 * contributions' own expenses (source MANUAL, "goal-contribution:" external
 * id) dated in the window that no settlement pairs with an automatic
 * occurrence: one that does is that occurrence, a commitment already
 * (`commitments`, loadCommitments over the same periods). The room's goal
 * money outside the plan (S8) reads the same figures.
 */
export async function loadGoalPlanHolds(
  periods: readonly PeriodInfo[],
  commitments: Map<string, CommitmentOccurrence[]>,
  context: Pick<AppContext, "today" | "rates" | "displayCurrency">,
  options: { payLanded?: PayLanded } = {},
): Promise<Map<string, GoalPlanHolds>> {
  const result = new Map<string, GoalPlanHolds>();
  if (periods.length === 0) return result;
  const payLanded = options.payLanded ?? (await loadPayLanded(periods, context));
  const windows = periods.map((period) => ({ period, ...contributionWindow(period, payLanded) }));
  const [twins, goals] = await Promise.all([
    prisma.transaction.findMany({
      where: {
        type: "EXPENSE",
        source: "MANUAL",
        externalId: { startsWith: MANUAL_CONTRIBUTION_EXTERNAL_ID_PREFIX },
        recurringSettlement: { is: null },
        OR: windows.map((window) => ({ date: { gte: window.from, lt: window.until } })),
      },
      select: { id: true, date: true, amount: true, currency: true, source: true, externalId: true },
    }),
    prisma.goal.findMany({ select: { id: true, achievedAt: true } }),
  ]);
  const goalOfContribution = new Map(
    (
      await prisma.goalContribution.findMany({
        where: { id: { in: twins.map((twin) => manualContributionIdFromTransaction(twin) as string) } },
        select: { id: true, goalId: true },
      })
    ).map((contribution) => [contribution.id, contribution.goalId]),
  );
  const achievedAt = new Map(goals.map((goal) => [goal.id, goal.achievedAt]));
  for (const { period, from, until } of windows) {
    const paired = new Set(
      whole(commitments.get(period.key) ?? []).flatMap((occurrence) =>
        occurrence.settledBy ? [occurrence.settledBy.transactionId] : [],
      ),
    );
    const movedByHand = new Map<string, number>();
    for (const twin of twins) {
      if (paired.has(twin.id) || twin.date.getTime() < from.getTime() || twin.date.getTime() >= until.getTime()) continue;
      const goalKey = goalOfContribution.get(manualContributionIdFromTransaction(twin) as string) ?? `row:${twin.id}`;
      movedByHand.set(
        goalKey,
        (movedByHand.get(goalKey) ?? 0) + convert(num(twin.amount), twin.currency, context.displayCurrency, context.rates),
      );
    }
    result.set(period.key, { movedByHand, reached: (goalId) => reachedBy(achievedAt.get(goalId), period) });
  }
  return result;
}
