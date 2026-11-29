import Link from "next/link";

import { GoalAchievedNote, GoalMeter } from "@/components/goals/goal-achieved";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { formatMoney } from "@/lib/currency";
import { formatDate, formatPeriodShort } from "@/lib/date-format";
import type { Dictionary, Locale } from "@/lib/i18n";

import type { GoalSummary } from "@/lib/data/goals";
import { reachedBy } from "@/lib/goal-plan";

export function GoalCard({
  goal,
  displayCurrency,
  locale,
  t,
}: {
  goal: GoalSummary;
  displayCurrency: string;
  locale: Locale;
  t: Dictionary["dashboard"];
}) {
  const showConverted = goal.currency !== displayCurrency;

  return (
    <Card size="sm" className="transition-colors hover:bg-accent/40">
      <CardHeader>
        <CardTitle>
          <Link href={`/goals/${goal.id}`} className="hover:underline">
            {goal.name}
          </Link>
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="space-y-1.5">
          <div className="flex items-baseline justify-between gap-2">
            <span className="figure text-lg">
              {formatMoney(goal.displaySaved, displayCurrency)}
            </span>
            <span className="text-xs text-muted-foreground tnum">
              {Math.round(goal.progress * 100)}%
            </span>
          </div>
          <GoalMeter goalId={goal.id} value={goal.progress} />
          <p className="text-xs text-muted-foreground">
            {t.of(formatMoney(goal.displayTarget, displayCurrency))}
            {showConverted
              ? ` · ${formatMoney(goal.savedAmount, goal.currency)} ${t.of(formatMoney(goal.targetAmount, goal.currency))}`
              : ""}
          </p>
          {goal.savedAhead > 0 ? (
            <p className="text-xs text-muted-foreground">
              {t.savedAhead(formatMoney(goal.displaySavedAhead, displayCurrency))}
            </p>
          ) : null}
        </div>

        {goal.achievedAt ? (
          <GoalAchievedNote goalId={goal.id} className="block text-xs text-[var(--good)]">
            {t.reached}
          </GoalAchievedNote>
        ) : goal.targetDate && goal.displayPerPeriod !== null ? (
          <p className="text-xs text-muted-foreground">
            <span className="text-foreground figure">
              {formatMoney(goal.displayPerPeriod, displayCurrency)}
            </span>{" "}
            {goal.plan.scheduled > 0 ? t.perPayPeriodByHand : t.perPayPeriod} ·{" "}
            {goal.plan.scheduled > 0 ? `${t.fromRecurring(formatMoney(goal.plan.scheduled, displayCurrency))} · ` : ""}
            {goal.periodsLeft === 0
              ? t.dueThisPeriod
              : t.periodsTo(goal.periodsLeft!, formatDate(goal.targetDate, locale))}
          </p>
        ) : goal.displayPacePerPeriod ? (
          <p className="text-xs text-muted-foreground">
            {t.pace}{" "}
            <span className="text-foreground figure">
              {formatMoney(goal.displayPacePerPeriod, displayCurrency)}
            </span>{" "}
            {t.perPeriod}
            {goal.projectedEnd ? ` · ${t.onTrackFor(formatDate(goal.projectedEnd, locale))}` : ""}
          </p>
        ) : (
          <p className="text-xs text-muted-foreground">{t.noContributionsYet}</p>
        )}
        {goal.plan.planned !== null && !reachedBy(goal.plan.achievedAt, goal.plan.period) && (goal.plan.planned > 0 || goal.plan.contributed > 0) ? (
          <p className="text-xs text-muted-foreground">
            {t.planVersusContributed(
              formatPeriodShort(goal.plan.period, locale),
              formatMoney(goal.plan.planned, displayCurrency),
              formatMoney(goal.plan.contributed, displayCurrency),
            )}
          </p>
        ) : goal.plan.contributed > 0 ? (
          <p className="text-xs text-muted-foreground">
            {t.contributedInPeriod(formatPeriodShort(goal.plan.period, locale), formatMoney(goal.plan.contributed, displayCurrency))}
          </p>
        ) : null}
      </CardContent>
    </Card>
  );
}
