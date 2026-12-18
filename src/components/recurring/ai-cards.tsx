"use client";

/**
 * Part E on the Recurring page: the next pay periods' pressure points above
 * the outlook (asked once when the page renders, cached server-side by the
 * outlook's figures), and the subscription review (automatic, fix 5). Both read only; nothing shows when AI is off or nothing
 * came back.
 */
import { useEffect, useRef, useState } from "react";

import { AiLabel } from "@/components/ai/ai-suggestion";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { adviceView, createAdviceScheduler } from "@/lib/ai/advice-request";
import { getDictionary, type Locale } from "@/lib/i18n";
import { recurringItemAnchor } from "@/lib/recurring-anchor";
import { outlookForecastAction, subscriptionAuditAction } from "@/server/actions/ai";

import type { SubscriptionAuditOutcome, SubscriptionReviewState } from "@/lib/data/ai-subscriptions";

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

/**
 * The subscription review (fix 5), with no button: the review cached for
 * today's set of subscriptions shows at once. When the set changed since
 * (a new or edited subscription) the card says it is reviewing and asks
 * once, debounced; any failure (budget spent, a rejected answer) shows
 * nothing. The page renders no card at all while AI is off.
 */
export function SubscriptionReviewCard({ initial, locale }: { initial: SubscriptionReviewState; locale: Locale }) {
  const t = getDictionary(locale).ai;
  const [state, setState] = useState<SubscriptionReviewState | { status: "failed" }>(initial);
  useEffect(() => {
    if (initial.status !== "missing") return;
    const asker = createAdviceScheduler<null, SubscriptionAuditOutcome>(
      () => subscriptionAuditAction(),
      (result) => {
        const review = adviceView(result);
        setState(review ? { status: "ready", review } : { status: "failed" });
      },
    );
    asker.request(null);
    return () => asker.cancel();
  }, [initial.status]);

  if (state.status === "off" || state.status === "too_few" || state.status === "failed") return null;
  const review = state.status === "ready" ? state.review : null;
  return (
    <Card data-ai-subscriptions={state.status}>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center justify-between gap-2">
          {t.subscriptionsTitle}
          {review ? <AiLabel locale={locale} /> : null}
        </CardTitle>
        <CardDescription>{t.subscriptionsDescription}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {review ? (
          <>
            <p className="text-sm">{review.summary}</p>
            {review.overlaps.length === 0 && review.review.length === 0 ? <p className="text-sm text-muted-foreground">{t.subscriptionsNothing}</p> : null}
            {review.overlaps.map((group, index) => (
              <div key={index} className="space-y-0.5 text-sm">
                <p className="font-medium">{t.subscriptionsOverlap(group.kind)}</p>
                <p className="text-muted-foreground">
                  {group.items.map((item, itemIndex) => (
                    <span key={item.id}>
                      {itemIndex > 0 ? ", " : null}
                      <a href={`#${recurringItemAnchor(item.id)}`} className="underline decoration-dotted underline-offset-4 hover:text-foreground">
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
          </>
        ) : (
          <p className="text-sm text-muted-foreground" aria-busy="true">
            {t.subscriptionsPending}
          </p>
        )}
      </CardContent>
    </Card>
  );
}
