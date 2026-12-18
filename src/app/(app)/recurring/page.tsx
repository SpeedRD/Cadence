import { OutlookForecastNote, SubscriptionReviewCard } from "@/components/recurring/ai-cards";
import { aiAvailable, readBudgetConfig } from "@/lib/llm/budget";
import { subscriptionReviewState } from "@/lib/data/ai-subscriptions";
import { CalendarRange, Calculator, PiggyBank, Plus, Repeat, Sparkles } from "lucide-react";
import Link from "next/link";

import { PageHeader } from "@/components/page-header";
import { PeriodOutlookView } from "@/components/recurring/period-outlook";
import { RecurringDialog } from "@/components/recurring/recurring-dialog";
import { RecurringList } from "@/components/recurring/recurring-list";
import { RecurringSuggestions } from "@/components/recurring/recurring-suggestions";
import { EmptyState } from "@/components/stat";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  FROM_AFFORD_SECTION_ID,
  summarizeAffordViability,
  type AffordViability,
} from "@/lib/afford-tracking";
import { formatMoney } from "@/lib/currency";
import { getAffordRechecks, getPeriodOutlook } from "@/lib/data/afford";
import { recordedPlanBreakdown, type PeriodBreakdown } from "@/lib/afford-breakdown";
import { getAppContext } from "@/lib/data/context";
import { listRecurringItems } from "@/lib/data/recurring";
import { findRecurringSuggestions } from "@/lib/data/recurring-suggestions";
import { toISODate } from "@/lib/date";
import { getDictionary } from "@/lib/i18n";
import { prisma } from "@/lib/prisma";

export const metadata = { title: "Recurring - Cadence" };

export default async function RecurringPage() {
  const context = await getAppContext();
  const t = getDictionary(context.language).recurring;
  const common = getDictionary(context.language).common;
  const [data, rechecks, outlook, suggestions, categories, accounts, goals] = await Promise.all([
    listRecurringItems(context),
    getAffordRechecks(),
    getPeriodOutlook(),
    findRecurringSuggestions(context),
    prisma.category.findMany({
      orderBy: { name: "asc" },
      select: { id: true, name: true, color: true },
    }),
    prisma.account.findMany({
      where: { status: "ACTIVE" },
      orderBy: { name: "asc" },
      select: { id: true, name: true, currency: true, transferTaxEnabled: true },
    }),
    prisma.goal.findMany({
      orderBy: [{ achievedAt: "asc" }, { name: "asc" }],
      select: { id: true, name: true, currency: true },
    }),
  ]);

  const today = toISODate(context.today);
  const currency = context.displayCurrency;
  // One verdict per tracked plan, reduced to the badge each row shows. A
  // From Afford row with no entry - paused, finished, or its account gone -
  // simply shows none.
  const viability: Record<string, AffordViability> = Object.fromEntries(
    rechecks.map((tracked) => [tracked.itemId, summarizeAffordViability(tracked.verdict)]),
  );
  // What each badge opens: the re-check's own figures for the period (and
  // check) the badge reports, as a short sum.
  const breakdowns: Record<string, PeriodBreakdown> = Object.fromEntries(
    rechecks.flatMap((tracked) => {
      const breakdown = recordedPlanBreakdown(tracked.verdict, tracked.name, context.rates);
      return breakdown ? [[tracked.itemId, breakdown]] : [];
    }),
  );
  const activeFromAfford = data.fromAfford.filter((row) => row.active).length;

  const aiConfig = readBudgetConfig();
  const aiOn = aiAvailable(aiConfig);
  // Detection's suggestions split in two: untracked subscriptions go to the
  // subscription review's card, every other pattern stays under "Looks
  // recurring" - each pattern in exactly one place, as in the Inbox.
  const untracked = suggestions.filter((suggestion) => suggestion.subscription);
  const looksRecurring = suggestions.filter((suggestion) => !suggestion.subscription);
  // The review cached for today's subscriptions and untracked list; reading
  // it never calls the API (fix 5).
  const subscriptionReview = aiOn ? await subscriptionReviewState(context.language, aiConfig, suggestions) : null;
  return (
    <div className="space-y-5">
      <PageHeader
        title={t.title}
        description={t.description}
        actions={
          <RecurringDialog
            categories={categories}
            accounts={accounts}
            goals={goals}
            values={{ nextDate: today, currency }}
            today={context.today}
            locale={context.language}
            trigger={
              <Button size="sm" className="max-sm:hidden">
                <Plus className="size-3.5" />
                {t.newItem}
              </Button>
            }
          />
        }
        titleAction={
          <RecurringDialog
            categories={categories}
            accounts={accounts}
            goals={goals}
            values={{ nextDate: today, currency }}
            today={context.today}
            locale={context.language}
            trigger={
              <Button size="sm">
                <Plus className="size-3.5" />
                {t.newItem}
              </Button>
            }
          />
        }
      />

      {/* The next pay periods as Afford projects them (src/lib/period-outlook.ts):
          what each expects in, what is spoken for, and what is left. */}
      {outlook.length > 0 ? (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <CalendarRange className="size-4 text-muted-foreground" />
              {t.outlookTitle}
            </CardTitle>
            <CardDescription>{t.outlookDescription}</CardDescription>
          </CardHeader>
          <CardContent>
            {aiOn ? <OutlookForecastNote locale={context.language} /> : null}
            <PeriodOutlookView periods={outlook} locale={context.language} />
          </CardContent>
        </Card>
      ) : null}

      <SubscriptionReviewCard
        initial={subscriptionReview}
        untracked={untracked}
        categories={categories}
        accounts={accounts}
        goals={goals}
        today={context.today}
        displayCurrency={currency}
        locale={context.language}
      />

      {/* Patterns in the organic ledger that look like an untracked bill
          (src/lib/recurring-detection.ts), scanned on every load of this
          page. Only here when there is something to review: each row is
          added or dismissed by hand, and the section goes away on its own
          once nothing is left. */}
      {looksRecurring.length > 0 ? (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Sparkles className="size-4 text-primary" />
              {t.suggestionsTitle}
            </CardTitle>
            <CardDescription>{t.suggestionsDescription(looksRecurring.length)}</CardDescription>
          </CardHeader>
          <CardContent>
            <RecurringSuggestions
              suggestions={looksRecurring}
              displayCurrency={currency}
              locale={context.language}
            />
          </CardContent>
        </Card>
      ) : null}

      <div className="grid gap-5 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Repeat className="size-4 text-muted-foreground" />
              {t.subscriptions}
            </CardTitle>
            <CardDescription>
              {t.monthlyAcrossActive(
                formatMoney(data.subscriptionsMonthly, currency),
                data.subscriptions.filter((row) => row.active).length,
              )}
            </CardDescription>
          </CardHeader>
          <CardContent>
            {data.subscriptions.length === 0 ? (
              <EmptyState
                title={t.noSubscriptionsTitle}
                description={t.noSubscriptionsDescription}
              />
            ) : (
              <RecurringList
                rows={data.subscriptions}
                categories={categories}
                accounts={accounts}
                goals={goals}
                displayCurrency={currency}
                today={context.today}
                locale={context.language}
              />
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <PiggyBank className="size-4 text-primary" />
              {t.recurringContributions}
            </CardTitle>
            <CardDescription>
              {t.monthlyGoingInto(formatMoney(data.contributionsMonthly, currency))}
            </CardDescription>
            <CardAction>
              <RecurringDialog
                categories={categories}
                accounts={accounts}
                goals={goals}
                values={{ nextDate: today, currency, kind: "CONTRIBUTION" }}
                today={context.today}
                locale={context.language}
                trigger={
                  <Button variant="ghost" size="xs">
                    <Plus className="size-3" />
                    {common.add}
                  </Button>
                }
              />
            </CardAction>
          </CardHeader>
          <CardContent>
            {data.contributions.length === 0 ? (
              <EmptyState
                title={t.noContributionsTitle}
                description={t.noContributionsDescription}
              />
            ) : (
              <RecurringList
                rows={data.contributions}
                categories={categories}
                accounts={accounts}
                goals={goals}
                displayCurrency={currency}
                today={context.today}
                locale={context.language}
              />
            )}
          </CardContent>
        </Card>
      </div>

      {/* Plans recorded by Afford's "I bought this". Their own section, not
          a subscription with a tag: each one still paying is re-checked here
          against today's projections (see recheckAffordItems). The id is
          the Dashboard alert's link target. */}
      <Card id={FROM_AFFORD_SECTION_ID} className="scroll-mt-20">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Calculator className="size-4 text-muted-foreground" />
            {t.fromAfford}
          </CardTitle>
          <CardDescription>
            {t.fromAffordDescription(formatMoney(data.fromAffordMonthly, currency), activeFromAfford)}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {data.fromAfford.length === 0 ? (
            <EmptyState
              title={t.noFromAffordTitle}
              description={t.noFromAffordDescription}
              action={
                <Button asChild variant="outline" size="sm">
                  <Link href="/afford">{t.openAfford}</Link>
                </Button>
              }
            />
          ) : (
            <RecurringList
              rows={data.fromAfford}
              categories={categories}
              accounts={accounts}
              goals={goals}
              displayCurrency={currency}
              today={context.today}
              locale={context.language}
              viability={viability}
              breakdowns={breakdowns}
            />
          )}
        </CardContent>
      </Card>
    </div>
  );
}
