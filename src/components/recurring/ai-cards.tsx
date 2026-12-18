"use client";

/**
 * Part E on the Recurring page: the next pay periods' pressure points above
 * the outlook (asked once when the page renders, cached server-side by the
 * outlook's figures), and the subscription review card (its AI part
 * automatic, fix 5; its untracked subscriptions deterministic). The AI parts
 * read only and show nothing when AI is off or nothing came back.
 */
import { Plus, X } from "lucide-react";
import { useEffect, useRef, useState, useTransition } from "react";
import { toast } from "sonner";

import { AiLabel } from "@/components/ai/ai-suggestion";
import { RecurringDialog } from "@/components/recurring/recurring-dialog";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { adviceView, createAdviceScheduler } from "@/lib/ai/advice-request";
import { formatMoney } from "@/lib/currency";
import { formatDate } from "@/lib/date-format";
import { getDictionary, type Locale } from "@/lib/i18n";
import { recurringItemAnchor, untrackedSubscriptionAnchor } from "@/lib/recurring-anchor";
import { outlookForecastAction, subscriptionAuditAction } from "@/server/actions/ai";
import { dismissRecurringSuggestionAction } from "@/server/actions/recurring";

import type { Option } from "@/components/form/selects";
import type { SubscriptionAuditOutcome, SubscriptionReviewState } from "@/lib/data/ai-subscriptions";
import type { RecurringSuggestion } from "@/lib/recurring-detection";

export function OutlookForecastNote({ locale }: { locale: Locale }) {
  const t = getDictionary(locale).ai;
  const [forecast, setForecast] = useState<{ headline: string; points: string[] } | null>(null);
  const asked = useRef(false);
  useEffect(() => {
    if (asked.current) return;
    asked.current = true;
    void outlookForecastAction()
      .then((result) => {
        if (result.ok) setForecast({ headline: result.headline, points: result.points });
      })
      .catch(() => undefined);
  }, []);
  if (!forecast) return null;
  return (
    <div className="mb-4 space-y-1.5 rounded-md border border-border/70 p-3" data-ai-outlook>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="text-sm font-medium">{forecast.headline}</p>
        <AiLabel locale={locale} />
      </div>
      <ul className="list-disc space-y-0.5 pl-4 text-hint text-muted-foreground">
        {forecast.points.map((point, index) => (
          <li key={index}>{point}</li>
        ))}
      </ul>
      <span className="sr-only">{t.forecastTitle}</span>
    </div>
  );
}

/** One untracked subscription row's identity (and its Inbox key). */
function untrackedKey(row: RecurringSuggestion): string {
  return `${row.accountId}:${row.merchantKey}`;
}

/**
 * The subscription review card. Two parts:
 *
 * - "You pay these but they aren't tracked": the subscriptions recurring
 *   detection found in the charges with no recurring item (deterministic -
 *   shown with AI on or off). Each has "Track it", which opens the New
 *   recurring item dialog filled in from the charges (the owner saves it;
 *   nothing is created before), and "Not a subscription", which dismisses
 *   the merchant on that account for good (the suggestion dismissal the
 *   "Looks recurring" list and the Inbox share).
 * - The AI review (fix 5), with no button: the review cached for today's
 *   subscriptions and untracked list shows at once; when either changed
 *   since, the card says it is reviewing and asks once, debounced; any
 *   failure (budget spent, a rejected answer) shows nothing of it. Its
 *   untracked lines order and annotate the rows above.
 *
 * Renders nothing when there is neither.
 */
export function SubscriptionReviewCard({
  initial,
  untracked,
  categories,
  accounts,
  goals,
  today,
  displayCurrency,
  locale,
}: {
  /** null while AI is off. */
  initial: SubscriptionReviewState | null;
  untracked: RecurringSuggestion[];
  categories: Option[];
  accounts: Option[];
  goals: Option[];
  today: Date;
  displayCurrency: string;
  locale: Locale;
}) {
  const t = getDictionary(locale).ai;
  const [state, setState] = useState<SubscriptionReviewState | { status: "failed" } | null>(initial);
  const [tracking, setTracking] = useState<RecurringSuggestion | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [, startTransition] = useTransition();
  const initialStatus = initial?.status ?? null;
  useEffect(() => {
    if (initialStatus !== "missing") return;
    const asker = createAdviceScheduler<null, SubscriptionAuditOutcome>(
      () => subscriptionAuditAction(),
      (result) => {
        const review = adviceView(result);
        setState(review ? { status: "ready", review } : { status: "failed" });
      },
    );
    asker.request(null);
    return () => asker.cancel();
  }, [initialStatus]);

  const review = state?.status === "ready" ? state.review : null;
  const showAi = state?.status === "ready" || state?.status === "missing";
  if (!showAi && untracked.length === 0) return null;

  // The AI's order and line for each untracked row, when it has one; rows it
  // did not rank keep detection's order after the ranked ones.
  const why = new Map((review?.untracked ?? []).map((line) => [line.key, line.why]));
  const rank = new Map((review?.untracked ?? []).map((line, index) => [line.key, index]));
  const rows = [...untracked].sort((a, b) => (rank.get(untrackedKey(a)) ?? Infinity) - (rank.get(untrackedKey(b)) ?? Infinity));

  const dismiss = (row: RecurringSuggestion) => {
    const key = untrackedKey(row);
    setBusyKey(key);
    startTransition(async () => {
      const formData = new FormData();
      formData.set("accountId", row.accountId);
      formData.set("merchantKey", row.merchantKey);
      const result = await dismissRecurringSuggestionAction(null, formData);
      if (result?.error) toast.error(result.error);
      else if (result?.message) toast.success(result.message);
      setBusyKey((current) => (current === key ? null : current));
    });
  };

  return (
    <Card data-ai-subscriptions={state?.status ?? "off"}>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center justify-between gap-2">
          {t.subscriptionsTitle}
          {review ? <AiLabel locale={locale} /> : null}
        </CardTitle>
        <CardDescription>{showAi ? t.subscriptionsDescription : t.subscriptionsDescriptionPlain}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {rows.length > 0 ? (
          <div className="space-y-2" data-untracked-subscriptions={rows.length}>
            <div>
              <p className="text-sm font-medium">{t.untrackedHeading}</p>
              <p className="text-hint text-muted-foreground">{t.untrackedHint}</p>
            </div>
            <ul className="divide-y divide-border/70 rounded-md border border-border/70">
              {rows.map((row) => {
                const key = untrackedKey(row);
                const last = row.occurrences[row.occurrences.length - 1];
                const next = row.nextDates.reduce((soonest, date) => (date.getTime() < soonest.getTime() ? date : soonest));
                const primary =
                  row.typicalAccountAmount !== null && row.accountCurrency
                    ? formatMoney(row.typicalAccountAmount, row.accountCurrency)
                    : formatMoney(row.typicalDisplayAmount, displayCurrency);
                const original = row.currency !== (row.typicalAccountAmount !== null ? row.accountCurrency : displayCurrency) ? formatMoney(row.typicalAmount, row.currency) : null;
                const line = why.get(key);
                return (
                  <li key={key} id={untrackedSubscriptionAnchor(row.accountId, row.merchantKey)} className="scroll-mt-20 space-y-2 p-3" data-untracked={key}>
                    <div className="flex flex-wrap items-start gap-x-3 gap-y-1">
                      <div className="min-w-[12rem] flex-1">
                        <p className="truncate text-sm font-medium">{row.name}</p>
                        <p className="text-hint text-muted-foreground">{t.untrackedLine(row.cadence)}</p>
                        <p className="text-hint text-muted-foreground">
                          {t.untrackedLast(formatDate(last.date, locale))}
                          {` · ${t.untrackedNext(formatDate(next, locale))}`}
                          {row.accountName ? ` · ${row.accountName}` : ""}
                        </p>
                        {line ? <p className="text-hint text-muted-foreground">{line}</p> : null}
                      </div>
                      <div className="shrink-0 sm:text-right">
                        <p className="text-sm">
                          <span className="text-hint text-muted-foreground">{t.untrackedTypical}</span> <span className="figure">{primary}</span>
                        </p>
                        {original ? <p className="figure figure-sm text-hint text-muted-foreground">{original}</p> : null}
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <Button type="button" size="xs" disabled={busyKey === key} onClick={() => setTracking(row)}>
                        <Plus />
                        {t.trackIt}
                      </Button>
                      <Button type="button" variant="ghost" size="xs" disabled={busyKey === key} title={t.notASubscriptionHint} onClick={() => dismiss(row)}>
                        <X />
                        {t.notASubscription}
                      </Button>
                    </div>
                  </li>
                );
              })}
            </ul>
          </div>
        ) : null}

        {showAi ? (
          review ? (
            <div className="space-y-3">
              <p className="text-sm">{review.summary}</p>
              {review.overlaps.length === 0 && review.review.length === 0 && rows.length === 0 ? <p className="text-sm text-muted-foreground">{t.subscriptionsNothing}</p> : null}
              {review.overlaps.map((group, index) => (
                <div key={index} className="space-y-0.5 text-sm">
                  <p className="font-medium">{t.subscriptionsOverlap(group.kind)}</p>
                  <p className="text-muted-foreground">
                    {group.items.map((item, itemIndex) => (
                      <span key={item.id}>
                        {itemIndex > 0 ? ", " : null}
                        <a href={item.href.slice(item.href.indexOf("#"))} className="underline decoration-dotted underline-offset-4 hover:text-foreground">
                          {item.name}
                        </a>
                      </span>
                    ))}
                  </p>
                  <p className="text-hint text-muted-foreground">{group.why}</p>
                </div>
              ))}
              {review.review.length > 0 ? (
                <div className="space-y-1 text-sm">
                  <p className="font-medium">{t.subscriptionsReview}</p>
                  <ul className="space-y-1">
                    {review.review.map((item) => (
                      <li key={item.id}>
                        <a href={`#${recurringItemAnchor(item.id)}`} className="underline decoration-dotted underline-offset-4">
                          {item.name}
                        </a>{" "}
                        <span className="text-hint text-muted-foreground">· {item.why}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </div>
          ) : (
            <p className="text-sm text-muted-foreground" aria-busy="true">
              {t.subscriptionsPending}
            </p>
          )
        ) : null}
      </CardContent>
      <RecurringDialog
        categories={categories}
        accounts={accounts}
        goals={goals}
        today={today}
        locale={locale}
        open={tracking !== null}
        onOpenChange={(open) => {
          if (!open) setTracking(null);
        }}
        values={
          tracking
            ? {
                name: tracking.prefill.name,
                amount: tracking.prefill.amount,
                currency: tracking.prefill.currency,
                frequency: tracking.prefill.frequency,
                kind: "SUBSCRIPTION",
                nextDate: tracking.prefill.nextDate,
                anchorDay: tracking.prefill.anchorDay,
                categoryId: tracking.prefill.categoryId,
                accountId: tracking.prefill.accountId,
                note: tracking.prefill.note,
              }
            : { nextDate: "" }
        }
      />
    </Card>
  );
}
