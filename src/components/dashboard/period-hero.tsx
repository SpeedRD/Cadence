import { ChevronDown } from "lucide-react";
import Link from "next/link";

import { Meter, meterStatus } from "@/components/meter";
import { PeriodRail } from "@/components/period-rail";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { formatMoney } from "@/lib/currency";
import { formatDayMonth, formatPeriodLong, formatPeriodShort } from "@/lib/date-format";
import type { Dictionary, Locale } from "@/lib/i18n";
import { categoryBudgetsHref } from "@/lib/flexible-room";
import { periodKey } from "@/lib/period";
import { periodHeadline } from "@/lib/period-headline";
import { cn } from "@/lib/utils";

import type { PeriodSummary } from "@/lib/data/period-summary";

export function PeriodHero({
  summary,
  elapsed,
  recommended = null,
  accounts,
  locale,
  t,
}: {
  summary: PeriodSummary;
  elapsed: number;
  /**
   * The money in the accounts today, from the balances the Accounts page
   * shows (getAccountBalances, balancesTotal): the total in summary.currency
   * and each active account in its own currency.
   */
  accounts: { total: number; list: { id: string; name: string; currency: string; balance: number }[] };
  /**
   * This period's flexible room from its confirmed payday check-in (K4,
   * src/lib/data/flexible-room.ts), in summary.currency: `available` may be
   * zero or negative - shown as a shortfall, and then not carried to the
   * budget form - and `unallocated` is what the budgets leave in no budget.
   * Null when the period has no confirmed check-in, an overall budget is set,
   * or the budgets hold all of it.
   */
  recommended?: { available: number; unallocated: number } | null;
  locale: Locale;
  t: Dictionary["dashboard"];
}) {
  const { period, currency } = summary;
  const headline = periodHeadline(summary, recommended?.unallocated ?? 0);
  const suggestedBudget = recommended?.available ?? null;
  const carriesSuggestion = suggestedBudget !== null && suggestedBudget > 0;
  // `suggested` is read by src/app/(app)/budgets/page.tsx to pre-fill (never
  // save) the overall budget field. A zero/negative figure is shown above but
  // not carried: the budget form rejects negatives and 0 would be a real budget.
  const setBudgetHref = carriesSuggestion
    ? `/budgets?${new URLSearchParams({
        period: periodKey(period),
        suggested: suggestedBudget.toFixed(2),
      })}`
    : "/budgets";

  return (
    <Card className="gap-0 overflow-hidden p-0">
      <div className="grid gap-8 p-5 sm:p-6 lg:grid-cols-[minmax(0,1fr)_260px]">
        <div className="space-y-6">
          <div className="space-y-3">
            <div className="flex items-baseline justify-between gap-3">
              <p className="eyebrow">
                {t.periodPrefix} {period.period} ·{" "}
                {/* The long label (with the month spelled out and the year)
                    is wider than the eyebrow's share of a phone and wraps or
                    clips the days-left note beside it, in either language. */}
                <span className="sm:hidden">{formatPeriodShort(period, locale)}</span>
                <span className="max-sm:hidden">{formatPeriodLong(period, locale)}</span>
              </p>
              <p className="text-xs text-muted-foreground">
                {summary.daysRemaining === 0
                  ? t.closed
                  : t.daysLeftOfTotal(summary.daysRemaining, period.totalDays)}
              </p>
            </div>
            <PeriodRail totalDays={period.totalDays} elapsed={elapsed} />
            <div className="flex justify-between text-hint text-muted-foreground">
              <span>{formatDayMonth(period.start, locale)}</span>
              <span>{formatDayMonth(period.end, locale)}</span>
            </div>
          </div>

          {summary.hasBudget ? (
            <div className="space-y-3" data-hero-headline={headline.over ? "over" : "left"}>
              {/* One headline in words (src/lib/period-headline.ts), then the
                  three-line sum it comes from. */}
              <div className="space-y-1.5">
                <p
                  className={cn(
                    "figure figure-xl text-5xl leading-none font-medium",
                    headline.over && "text-[var(--critical)]",
                  )}
                >
                  {formatMoney(headline.amount, currency)}
                </p>
                <p className="text-base font-medium">
                  {headline.over ? t.heroOverWords : t.heroLeftWords}
                  <span className="font-normal text-muted-foreground">
                    {" - "}
                    {headline.daysRemaining === 0
                      ? t.heroPeriodClosed
                      : headline.perDay !== null
                        ? t.heroPerDay(formatMoney(headline.perDay, currency), headline.daysRemaining)
                        : t.heroDaysLeft(headline.daysRemaining)}
                  </span>
                </p>
                {headline.unbudgetedRoom > 0 ? (
                  <p className="text-sm text-muted-foreground" data-hero-unbudgeted>
                    {t.heroUnbudgetedRoom(formatMoney(headline.unbudgetedRoom, currency))}{" "}
                    <Link
                      href={categoryBudgetsHref(periodKey(period))}
                      className="underline underline-offset-4"
                    >
                      {t.recommendedBudgetItHere}
                    </Link>
                  </p>
                ) : null}
              </div>
              <dl className="max-w-sm space-y-1 text-sm" data-hero-sum>
                <div className="flex justify-between gap-3">
                  <dt className="text-muted-foreground">{t.heroBudgeted}</dt>
                  <dd className="figure">{formatMoney(headline.budgeted, currency)}</dd>
                </div>
                <div className="flex justify-between gap-3">
                  <dt className="text-muted-foreground">{t.heroSpent}</dt>
                  <dd className="figure whitespace-nowrap">− {formatMoney(headline.spent, currency)}</dd>
                </div>
                <div className="flex justify-between gap-3 border-t border-border/70 pt-1 font-medium">
                  <dt>{headline.over ? t.heroOver : t.heroLeft}</dt>
                  <dd className={cn("figure", headline.over ? "text-[var(--critical)]" : "text-[var(--good)]")}>
                    {formatMoney(headline.amount, currency)}
                  </dd>
                </div>
              </dl>
              <div className="max-w-sm">
                <Meter
                  value={summary.spent}
                  max={summary.periodBudget}
                  status={summary.periodBudget > 0 ? meterStatus(summary.spent, summary.periodBudget) : "neutral"}
                />
              </div>
              {headline.outsideBudget > 0 ? (
                <p className="text-hint text-muted-foreground">
                  {t.heroOutsideBudget(formatMoney(headline.outsideBudget, currency))}
                </p>
              ) : null}
              {/* The budgets leave part of the plan's room in no budget (D24):
                  said here, with the way to budget it, rather than hidden
                  because some category has a budget. */}
              {recommended && recommended.unallocated > 0 ? (
                <div className="space-y-2 pt-1">
                  {!headline.over ? (
                  <p className="text-sm font-medium">
                    {t.recommendedUnallocated(
                      formatMoney(recommended.available, currency),
                      formatMoney(recommended.unallocated, currency),
                    )}{" "}
                    <Link
                      href={categoryBudgetsHref(periodKey(period))}
                      className="underline underline-offset-4"
                    >
                      {t.recommendedBudgetItHere}
                    </Link>
                    {t.recommendedUnallocatedRest}
                  </p>
                  ) : null}
                  <Button asChild size="sm" variant="outline">
                    <Link href={categoryBudgetsHref(periodKey(period))}>
                      {t.setPeriodBudget}
                    </Link>
                  </Button>
                </div>
              ) : null}
            </div>
          ) : (
            <div className="space-y-3">
              <p className="eyebrow">{t.safeToSpendPerDay}</p>
              <p className="text-sm text-muted-foreground">
                {t.setBudgetPrompt}
              </p>
              {summary.spent > 0 ? (
                <p className="text-sm">{t.heroSpentSoFar(formatMoney(summary.spent, currency))}</p>
              ) : null}
              {suggestedBudget !== null ? (
                <p
                  className={
                    carriesSuggestion
                      ? "text-sm font-medium"
                      : "text-sm font-medium text-[var(--critical)]"
                  }
                >
                  {carriesSuggestion
                    ? t.recommendedBudget(formatMoney(suggestedBudget, currency))
                    : t.recommendedShortfall(formatMoney(suggestedBudget, currency))}
                </p>
              ) : null}
              <Button asChild size="sm">
                <Link href={setBudgetHref}>{t.setPeriodBudget}</Link>
              </Button>
            </div>
          )}
        </div>

        <div className="grid gap-5 border-t border-border/70 pt-5 lg:border-t-0 lg:border-l lg:pt-0 lg:pl-6">
          {/* What the accounts hold today, from the balances the Accounts
              page shows; each account on tap. */}
          <details className="group space-y-2" data-money-in-accounts>
            <summary className="flex cursor-pointer list-none flex-col gap-1 rounded-sm max-sm:min-h-11 [&::-webkit-details-marker]:hidden">
              <span className="flex items-center justify-between gap-2">
                <span className="eyebrow">{t.moneyInAccounts}</span>
                <ChevronDown aria-hidden className="size-3.5 shrink-0 text-muted-foreground transition-transform group-open:rotate-180" />
              </span>
              <span className="figure figure-lg text-2xl">{formatMoney(accounts.total, currency)}</span>
              <span className="text-hint text-muted-foreground">
                <span className="sm:hidden">{t.moneyInAccountsHint(accounts.list.length)}</span>
                <span className="max-sm:hidden">{t.moneyInAccountsHintDesktop(accounts.list.length)}</span>
              </span>
            </summary>
            <ul className="space-y-1 border-l-2 border-border/70 pl-3">
              {accounts.list.map((account) => (
                <li key={account.id} className="flex items-baseline justify-between gap-3 text-hint">
                  <span className="min-w-0 truncate text-muted-foreground">{account.name}</span>
                  <span className={cn("figure shrink-0", account.balance < 0 && "text-[var(--critical)]")}>
                    {formatMoney(account.balance, account.currency)}
                  </span>
                </li>
              ))}
            </ul>
          </details>

          <dl className="grid grid-cols-2 gap-4 lg:grid-cols-1">
            <div className="space-y-1">
              <dt className="eyebrow">{t.committed}</dt>
              <dd className="figure text-base">
                {formatMoney(summary.committed, currency)}
              </dd>
              <p className="text-hint text-muted-foreground">
                {t.itemsDueBefore(summary.committedItems.length, formatDayMonth(period.end, locale))}
              </p>
            </div>
            <div className="space-y-1">
              <dt className="eyebrow">{t.income}</dt>
              <dd className="figure text-base">
                {formatMoney(summary.income, currency)}
              </dd>
              <p className="text-hint text-muted-foreground">
                {t.loggedThisPeriod}
              </p>
            </div>
          </dl>
        </div>
      </div>
    </Card>
  );
}
