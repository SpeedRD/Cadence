import { Plus } from "lucide-react";
import Link from "next/link";

import { ContributionDialog } from "@/components/goals/contribution-dialog";
import { DebtPayoffComparator } from "@/components/goals/debt-payoff-comparator";
import { GoalActions } from "@/components/goals/goal-actions";
import { GoalAchievedNote, GoalMeter } from "@/components/goals/goal-achieved";
import { GoalDialog } from "@/components/goals/goal-dialog";
import { PageHeader } from "@/components/page-header";
import { EmptyState } from "@/components/stat";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { formatMoney } from "@/lib/currency";
import { getAppContext } from "@/lib/data/context";
import { listDebtGoals } from "@/lib/data/debt-payoff";
import { listGoals } from "@/lib/data/goals";
import { planPeriodRef } from "@/lib/data/payday";
import { toISODate } from "@/lib/date";
import { formatDate, formatPeriodShort } from "@/lib/date-format";
import { MIN_DEBTS_TO_COMPARE } from "@/lib/debt-payoff";
import { getDictionary } from "@/lib/i18n";
import { periodKey } from "@/lib/period";
import { prisma } from "@/lib/prisma";
import { reachedBy } from "@/lib/goal-plan";

export const metadata = { title: "Goals - Cadence" };

export default async function GoalsPage() {
  const context = await getAppContext();
  const [goals, accounts] = await Promise.all([
    listGoals(context),
    prisma.account.findMany({
      where: { status: "ACTIVE" },
      orderBy: { name: "asc" },
      select: { id: true, name: true, currency: true },
    }),
  ]);
  const today = toISODate(context.today);
  const t = getDictionary(context.language).goals;
  const common = getDictionary(context.language).common;
  const planRef = planPeriodRef(context);
  // The comparator's inputs; with fewer than two debts marked there is no
  // order to compare and the page shows nothing for it.
  const debts = goals.some((goal) => goal.isDebt) ? await listDebtGoals(context) : [];

  return (
    <div className="space-y-5">
      <PageHeader
        title={t.title}
        description={t.description}
        actions={
          <GoalDialog
            values={{ currency: context.displayCurrency }}
            locale={context.language}
            trigger={
              <Button size="sm" className="max-sm:hidden">
                <Plus className="size-3.5" />
                {t.newGoal}
              </Button>
            }
          />
        }
        titleAction={
          <GoalDialog
            values={{ currency: context.displayCurrency }}
            locale={context.language}
            trigger={
              <Button size="sm">
                <Plus className="size-3.5" />
                {t.newGoal}
              </Button>
            }
          />
        }
      />

      {goals.length === 0 ? (
        <EmptyState
          title={t.noGoalsTitle}
          description={t.noGoalsDescription}
          action={
            <GoalDialog
              values={{ currency: context.displayCurrency }}
              locale={context.language}
              trigger={<Button size="sm">{t.createFirstGoal}</Button>}
            />
          }
        />
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {goals.map((goal) => (
            <Card key={goal.id}>
              <CardContent className="space-y-4">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <Link
                      href={`/goals/${goal.id}`}
                      className="text-base font-medium hover:underline"
                    >
                      {goal.name}
                    </Link>
                    <p className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                      {goal.achievedAt
                        ? t.reached
                        : goal.targetDate
                          ? t.targetDate(formatDate(goal.targetDate, context.language))
                          : t.noTargetDate}
                      {goal.isDebt ? <Badge variant="outline">{t.debtBadge}</Badge> : null}
                    </p>
                  </div>
                  <GoalActions
                    locale={context.language}
                    goal={{
                      id: goal.id,
                      name: goal.name,
                      targetAmount: goal.targetAmount,
                      currency: goal.currency,
                      targetDate: goal.targetDate
                        ? toISODate(goal.targetDate)
                        : null,
                      isDebt: goal.isDebt,
                    }}
                  />
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="figure text-xl">
                      {formatMoney(goal.displaySaved, goal.displayCurrency)}
                    </span>
                    <span className="text-xs text-muted-foreground tnum">
                      {t.percentOf(
                        Math.round(goal.progress * 100),
                        formatMoney(goal.displayTarget, goal.displayCurrency),
                      )}
                    </span>
                  </div>
                  <GoalMeter goalId={goal.id} value={goal.progress} size="lg" />
                  {goal.currency !== goal.displayCurrency ? (
                    <p className="figure figure-sm text-hint text-muted-foreground">
                      {formatMoney(goal.savedAmount, goal.currency)}{" "}
                      {t.ofAmount(formatMoney(goal.targetAmount, goal.currency))}
                    </p>
                  ) : null}
                  {goal.savedAhead > 0 ? (
                    <p className="text-hint text-muted-foreground">
                      {t.savedAhead(formatMoney(goal.displaySavedAhead, goal.displayCurrency))}
                    </p>
                  ) : null}
                </div>

                <div className="flex items-end justify-between gap-3">
                  <div className="text-xs text-muted-foreground">
                    {goal.achievedAt ? (
                      <GoalAchievedNote goalId={goal.id} className="text-[var(--good)]">
                        {t.fullyFunded}
                      </GoalAchievedNote>
                    ) : goal.displayPerPeriod !== null ? (
                      <>
                        <span className="figure text-foreground">
                          {formatMoney(goal.displayPerPeriod, goal.displayCurrency)}
                        </span>{" "}
                        {goal.plan.scheduled > 0 ? t.perPayPeriodByHand : t.perPayPeriod}
                        {goal.plan.scheduled > 0
                          ? ` · ${t.fromRecurring(formatMoney(goal.plan.scheduled, goal.displayCurrency))}`
                          : ""}
                        {goal.periodsLeft !== null
                          ? goal.periodsLeft === 0
                            ? ` · ${t.dueThisPeriod}`
                            : ` · ${t.periodsLeft(goal.periodsLeft)}`
                          : ""}
                      </>
                    ) : goal.displayPacePerPeriod ? (
                      <>
                        {t.pace}{" "}
                        <span className="figure text-foreground">
                          {formatMoney(goal.displayPacePerPeriod, goal.displayCurrency)}
                        </span>{" "}
                        {t.perPeriod}
                        {goal.projectedEnd
                          ? ` · ${t.onTrackApprox(formatDate(goal.projectedEnd, context.language))}`
                          : ""}
                      </>
                    ) : (
                      t.toGo(formatMoney(goal.displayRemaining, goal.displayCurrency))
                    )}
                  </div>
                  <ContributionDialog
                    goalId={goal.id}
                    goalName={goal.name}
                    currency={goal.currency}
                    accounts={accounts}
                    defaultDate={today}
                    rates={context.rates.rates}
                    locale={context.language}
                    trigger={
                      <Button variant="outline" size="xs">
                        {common.add}
                      </Button>
                    }
                  />
                </div>

                {goal.plan.planned !== null && !reachedBy(goal.plan.achievedAt, goal.plan.period) && (goal.plan.planned > 0 || goal.plan.contributed > 0) ? (
                  <p className="text-xs text-muted-foreground">
                    {t.planVersusContributed(
                      formatPeriodShort(goal.plan.period, context.language),
                      formatMoney(goal.plan.planned, context.displayCurrency),
                      formatMoney(goal.plan.contributed, context.displayCurrency),
                    )}
                  </p>
                ) : goal.plan.contributed > 0 ? (
                  <p className="text-xs text-muted-foreground">
                    {t.contributedInPeriod(
                      formatPeriodShort(goal.plan.period, context.language),
                      formatMoney(goal.plan.contributed, context.displayCurrency),
                    )}
                  </p>
                ) : null}
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      {debts.length >= MIN_DEBTS_TO_COMPARE ? (
        <DebtPayoffComparator
          debts={debts.map((debt) => ({
            goalId: debt.goalId,
            name: debt.name,
            balance: debt.balance,
            minimum: debt.minimum,
            paidThisPeriod: debt.paidThisPeriod,
            targetPeriod: debt.targetPeriod,
            targetDate: debt.targetDate ? toISODate(debt.targetDate) : null,
          }))}
          currency={context.displayCurrency}
          planPeriod={periodKey(planRef)}
          locale={context.language}
        />
      ) : null}
    </div>
  );
}
