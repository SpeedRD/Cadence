"use client";

/**
 * Part E (added on my own) on the Recurring page: the next pay periods'
 * pressure points above the outlook (asked once when the page renders,
 * cached server-side by the outlook's figures), and the subscription review
 * on its button. Both read only; nothing shows when AI is off or nothing
 * came back.
 */
import { LoaderCircle } from "lucide-react";
import { useEffect, useRef, useState, useTransition } from "react";

import { AiLabel } from "@/components/ai/ai-suggestion";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { getDictionary, type Locale } from "@/lib/i18n";
import { outlookForecastAction, subscriptionAuditAction } from "@/server/actions/ai";

import type { SubscriptionAuditOutcome } from "@/lib/data/ai-subscriptions";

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

export function SubscriptionReviewCard({ locale }: { locale: Locale }) {
  const t = getDictionary(locale).ai;
  const [pending, start] = useTransition();
  const [result, setResult] = useState<SubscriptionAuditOutcome | null>(null);
  const ask = () =>
    start(async () => {
      setResult(await subscriptionAuditAction().catch(() => ({ ok: false as const, reason: "error" as const })));
    });
  const failure = result && !result.ok ? result.reason : null;
  return (
    <Card data-ai-subscriptions>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center justify-between gap-2">
          {t.subscriptionsTitle}
          {result?.ok ? <AiLabel locale={locale} /> : null}
        </CardTitle>
        <CardDescription>{t.subscriptionsDescription}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {result?.ok ? (
          <>
            <p className="text-sm">{result.summary}</p>
            {result.overlaps.length === 0 && result.review.length === 0 ? <p className="text-sm text-muted-foreground">{t.subscriptionsNothing}</p> : null}
            {result.overlaps.map((group, index) => (
              <div key={index} className="space-y-0.5 text-sm">
                <p className="font-medium">{t.subscriptionsOverlap(group.kind)}</p>
                <p className="text-muted-foreground">{group.items.map((item) => item.name).join(", ")}</p>
                <p className="text-hint text-muted-foreground">{group.why}</p>
              </div>
            ))}
            {result.review.length > 0 ? (
              <div className="space-y-1 text-sm">
                <p className="font-medium">{t.subscriptionsReview}</p>
                <ul className="space-y-1">
                  {result.review.map((item) => (
                    <li key={item.id}>
                      {item.name} <span className="text-hint text-muted-foreground">· {item.why}</span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </>
        ) : (
          <div className="flex flex-wrap items-center gap-3">
            <Button type="button" variant="outline" size="sm" className="max-sm:min-h-11" disabled={pending} onClick={ask}>
              {pending ? <LoaderCircle className="size-3.5 animate-spin" /> : null}
              {pending ? t.gettingAdvice : t.subscriptionsButton}
            </Button>
            {failure ? (
              <p className="text-hint text-muted-foreground">
                {failure === "too_few"
                  ? t.subscriptionsTooFew
                  : failure === "disabled" || failure === "no_key" || failure === "budget_month" || failure === "budget_day"
                    ? t.unavailable[failure]
                    : t.unavailable.failed}
              </p>
            ) : null}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
