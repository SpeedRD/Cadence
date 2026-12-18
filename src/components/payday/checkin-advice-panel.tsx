"use client";

/**
 * C1 in Step 4: the AI's pick of one Cadence-computed amount per flexible
 * category, each with its reason, plus "Apply all" and a per-row Apply.
 * Asked once when the step opens (the answer is cached server-side by its
 * facts); nothing shows when AI is off or no advice came back, and nothing
 * is saved until the owner confirms the check-in.
 */
import { useEffect, useRef, useState } from "react";

import { AiLabel } from "@/components/ai/ai-suggestion";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { formatMoney } from "@/lib/currency";
import { getDictionary, type Locale } from "@/lib/i18n";
import { round2 } from "@/lib/money";
import { checkinAdviceAction } from "@/server/actions/ai";

import type { AppliedAdviceRow } from "@/lib/ai/checkin-advice";

export function CheckinAdvicePanel({
  periodKey,
  available,
  planned,
  displayCurrency,
  onApply,
  locale,
}: {
  periodKey: string;
  available: number;
  /** Each category's planned amount now. */
  planned: Record<string, number>;
  displayCurrency: string;
  onApply: (categoryId: string, amount: number) => void;
  locale: Locale;
}) {
  const t = getDictionary(locale).ai;
  const [advice, setAdvice] = useState<{ summary: string; rows: AppliedAdviceRow[] } | null>(null);
  const asked = useRef(false);
  useEffect(() => {
    if (asked.current) return;
    asked.current = true;
    void checkinAdviceAction({ periodKey, available, planned })
      .then((result) => {
        // A category with nothing planned and nothing advised says nothing: left out.
        const rows = result.ok ? result.rows.filter((row) => !(row.amount === 0 && (planned[row.categoryId] ?? 0) === 0)) : [];
        if (result.ok && rows.length > 0) setAdvice({ summary: result.summary, rows });
      })
      .catch(() => undefined);
    // Asked once per opening of the step, with the room and rows it opened with.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  if (!advice) return null;
  const total = round2(advice.rows.reduce((sum, row) => sum + row.amount, 0));
  const pending = advice.rows.filter((row) => planned[row.categoryId] !== row.amount);
  return (
    <Card size="sm" data-ai-checkin-advice>
      <CardContent className="space-y-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <p className="text-sm font-medium">{t.checkinTitle}</p>
          <AiLabel locale={locale} />
        </div>
        <p className="text-sm text-muted-foreground">{advice.summary}</p>
        <ul className="divide-y divide-border/70">
          {advice.rows.map((row) => {
            const applied = planned[row.categoryId] === row.amount;
            return (
              <li key={row.categoryId} className="flex items-start justify-between gap-3 py-2 first:pt-0 last:pb-0" data-advice-row={row.categoryId}>
                <div className="min-w-0 text-sm">
                  <p>
                    <span className="font-medium">{row.name}</span>{" "}
                    <span className="figure">{formatMoney(row.amount, displayCurrency, { maximumFractionDigits: 0 })}</span>
                    <span className="text-badge text-muted-foreground"> · {t.checkinChoice[row.choice] ?? row.choice}</span>
                  </p>
                  <p className="text-hint text-muted-foreground">{row.why}</p>
                </div>
                <Button type="button" size="xs" variant="outline" className="shrink-0 max-sm:min-h-9" disabled={applied} onClick={() => onApply(row.categoryId, row.amount)}>
                  {applied ? t.applied : t.apply}
                </Button>
              </li>
            );
          })}
        </ul>
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/70 pt-2">
          <p className="text-hint text-muted-foreground">
            {t.checkinTotal(formatMoney(total, displayCurrency, { maximumFractionDigits: 0 }), formatMoney(available, displayCurrency, { maximumFractionDigits: 0 }))}
          </p>
          <Button type="button" size="sm" variant="outline" className="max-sm:min-h-11" disabled={pending.length === 0} onClick={() => pending.forEach((row) => onApply(row.categoryId, row.amount))}>
            {t.applyAll}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
