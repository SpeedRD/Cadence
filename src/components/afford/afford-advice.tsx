"use client";

/**
 * C2 under an Afford verdict: "Get advice" asks the reasoning model to pick
 * among alternatives Cadence evaluated with its own checks, and shows its
 * headline and points. "Use this" only fills the form with that option (and
 * checks it again); nothing is recorded from here. Hidden when AI is off.
 */
import { LoaderCircle } from "lucide-react";
import { useState, useTransition } from "react";

import { AiLabel } from "@/components/ai/ai-suggestion";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { getDictionary, type Locale } from "@/lib/i18n";
import { affordAdviceAction } from "@/server/actions/ai";

import type { AffordOptionFacts } from "@/lib/ai/afford-advice";

export function AffordAdvice({
  payload,
  onUse,
  locale,
}: {
  /** The purchase as entered (the calculator's payload). */
  payload: unknown;
  onUse: (change: AffordOptionFacts["change"]) => void;
  locale: Locale;
}) {
  const t = getDictionary(locale).ai;
  const [pending, start] = useTransition();
  const [advice, setAdvice] = useState<{ headline: string; points: string[]; recommended: AffordOptionFacts } | null>(null);
  const [unavailable, setUnavailable] = useState<string | null>(null);

  const ask = () =>
    start(async () => {
      const result = await affordAdviceAction(payload).catch(() => null);
      if (result?.ok) {
        setAdvice({ headline: result.headline, points: result.points, recommended: result.recommended });
        setUnavailable(null);
      } else {
        const reason = result?.reason;
        setUnavailable(
          reason === "disabled" || reason === "no_key" || reason === "budget_month" || reason === "budget_day"
            ? t.unavailable[reason]
            : t.unavailable.failed,
        );
      }
    });

  const label = (option: AffordOptionFacts) =>
    option.kind === "current"
      ? t.affordOption.current
      : option.kind === "later"
        ? t.affordOption.later
        : option.kind === "installments"
          ? t.affordOption.installments(option.installments)
          : t.affordOption.account(option.accountName);

  return (
    <Card size="sm" className="mt-5" data-ai-afford-advice>
      <CardContent className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm font-medium">{t.affordTitle}</p>
          {advice ? <AiLabel locale={locale} /> : null}
        </div>
        {advice ? (
          <>
            <p className="text-sm">{advice.headline}</p>
            <ul className="list-disc space-y-1 pl-4 text-sm text-muted-foreground">
              {advice.points.map((point, index) => (
                <li key={index}>{point}</li>
              ))}
            </ul>
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/70 pt-2">
              <p className="text-hint text-muted-foreground">{label(advice.recommended)}</p>
              {advice.recommended.kind === "current" ? (
                <span className="text-hint text-muted-foreground">{t.affordKeep}</span>
              ) : (
                <Button type="button" size="sm" variant="outline" className="max-sm:min-h-11" onClick={() => onUse(advice.recommended.change)}>
                  {t.affordUse}
                </Button>
              )}
            </div>
          </>
        ) : (
          <div className="flex flex-wrap items-center gap-3">
            <Button type="button" variant="outline" size="sm" className="max-sm:min-h-11" disabled={pending} onClick={ask}>
              {pending ? <LoaderCircle className="size-3.5 animate-spin" /> : null}
              {pending ? t.gettingAdvice : t.getAdvice}
            </Button>
            {unavailable ? <p className="text-hint text-muted-foreground">{unavailable}</p> : null}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
