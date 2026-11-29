import { PageHeader } from "@/components/page-header";
import { CategoryBars } from "@/components/reports/category-bars";
import { MonthlyTrendChart } from "@/components/reports/monthly-trend-chart";
import { TrendChart } from "@/components/reports/trend-chart";
import { EmptyState, Stat } from "@/components/stat";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { splitSpendingLines } from "@/lib/budget-spending";
import { formatMoney } from "@/lib/currency";
import { formatPeriodLong } from "@/lib/date-format";
import { getAppContext } from "@/lib/data/context";
import { getHistoricalMonthlyAverage } from "@/lib/data/monthly";
import { getPeriodSummary } from "@/lib/data/period-summary";
import { getSpendingTrendSummary } from "@/lib/data/reports";
import { getDictionary } from "@/lib/i18n";

export const metadata = { title: "Reports - Cadence" };

const TREND_PERIODS = 6;

export default async function ReportsPage() {
  const context = await getAppContext();
  const dictionary = getDictionary(context.language);
  const t = dictionary.reports;
  const [summary, { points: trend, average }, monthlyHistory] = await Promise.all([
    getPeriodSummary(context.currentPeriod, context),
    getSpendingTrendSummary(context, TREND_PERIODS),
    getHistoricalMonthlyAverage(context),
  ]);

  const spendingLines = summary.categories.filter((line) => line.spent > 0);
  const split = splitSpendingLines(spendingLines);
  const trendTotal = trend.reduce((total, point) => total + point.spent, 0);

  return (
    <div className="space-y-5">
      <PageHeader
        title={t.title}
        description={t.description(context.displayCurrency)}
      />

      <div className="grid gap-5 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>{t.spendingByCategory}</CardTitle>
            <CardDescription>{formatPeriodLong(summary.period, context.language)}</CardDescription>
          </CardHeader>
          <CardContent>
            {spendingLines.length === 0 ? (
              <EmptyState
                title={t.nothingSpentTitle}
                description={t.nothingSpentDescription}
              />
            ) : (
              // Fixed and everyday, each with its own total, from the same
              // lines (splitSpendingLines): the two totals add up to what
              // the period spent.
              <div className="space-y-6">
                {(
                  [
                    { key: "fixed", title: t.spendingFixed, hint: t.spendingFixedHint, lines: split.fixed, total: split.fixedTotal },
                    { key: "everyday", title: t.spendingEveryday, hint: t.spendingEverydayHint, lines: split.everyday, total: split.everydayTotal },
                  ] as const
                )
                  .filter((group) => group.lines.length > 0)
                  .map((group) => (
                    <section key={group.key} className="space-y-3" data-spending-group={group.key}>
                      <div className="flex items-baseline justify-between gap-3 border-b border-border/70 pb-1.5">
                        <h3 className="text-sm font-medium">
                          {group.title}
                          <span className="block text-badge font-normal text-muted-foreground">{group.hint}</span>
                        </h3>
                        <span className="figure text-sm font-medium">{formatMoney(group.total, summary.currency)}</span>
                      </div>
                      <CategoryBars
                        lines={group.lines}
                        currency={summary.currency}
                        uncategorizedLabel={dictionary.common.uncategorized}
                      />
                    </section>
                  ))}
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>{t.lastNPeriods(TREND_PERIODS)}</CardTitle>
            {average ? (
              <CardDescription>
                {t.averagePerPeriod(formatMoney(average.average, context.displayCurrency), average.periods)}
              </CardDescription>
            ) : null}
          </CardHeader>
          <CardContent>
            <TrendChart
              points={trend}
              currency={context.displayCurrency}
              currentKey={context.currentPeriod.key}
              locale={context.language}
              t={t}
            />
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardContent className="grid gap-6 sm:grid-cols-3">
          <Stat
            label={t.thisPeriod}
            value={formatMoney(summary.totalSpent, summary.currency)}
            hint={t.categoriesTouched(spendingLines.length)}
          />
          <Stat
            label={t.acrossNPeriods(TREND_PERIODS)}
            value={formatMoney(trendTotal, context.displayCurrency)}
          />
          <Stat
            label={t.incomeThisPeriod}
            value={formatMoney(summary.income, summary.currency)}
          />
        </CardContent>
      </Card>

      <div className="space-y-1 pt-2">
        <h2 className="text-base font-semibold">{t.monthlySectionTitle}</h2>
        <p className="text-sm text-muted-foreground">{t.monthlySectionDescription}</p>
      </div>

      {!monthlyHistory.sufficient ? (
        <Card>
          <CardContent>
            <EmptyState
              title={t.monthlyInsufficientTitle}
              description={t.monthlyInsufficientDescription(monthlyHistory.monthsUsed)}
            />
          </CardContent>
        </Card>
      ) : (
        <>
          <div className="grid gap-5 lg:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle>{t.monthlyCategoryBreakdown}</CardTitle>
                <CardDescription>{t.monthlyNormalSpendingNote}</CardDescription>
              </CardHeader>
              <CardContent>
                {monthlyHistory.averageLifestyleByCategory.length === 0 ? (
                  <EmptyState
                    title={t.nothingSpentTitle}
                    description={t.nothingSpentDescription}
                  />
                ) : (
                  <CategoryBars
                    lines={monthlyHistory.averageLifestyleByCategory}
                    currency={context.displayCurrency}
                    uncategorizedLabel={dictionary.common.uncategorized}
                  />
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>{t.monthlyTrendTitle(monthlyHistory.monthsUsed)}</CardTitle>
                <CardDescription>
                  {t.monthlyAverageSummary(
                    formatMoney(monthlyHistory.averageNormalSpending, context.displayCurrency),
                    monthlyHistory.monthsUsed,
                  )}
                </CardDescription>
              </CardHeader>
              <CardContent>
                <MonthlyTrendChart
                  months={monthlyHistory.months}
                  currency={context.displayCurrency}
                  locale={context.language}
                  t={t}
                />
              </CardContent>
            </Card>
          </div>

          <Card>
            <CardContent className="grid gap-6 sm:grid-cols-3">
              <Stat
                label={t.monthlyCommittedAverage}
                value={formatMoney(monthlyHistory.averageCommitted, context.displayCurrency)}
                hint={t.monthlyCommittedHint}
              />
              <Stat
                label={t.monthlySavingsAverage}
                value={formatMoney(monthlyHistory.averageSavingsInvesting, context.displayCurrency)}
                hint={t.monthlySavingsHint}
              />
              <Stat
                label={t.monthlyTotalOutflowAverage}
                value={formatMoney(monthlyHistory.averageTotalOutflow, context.displayCurrency)}
              />
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
}
