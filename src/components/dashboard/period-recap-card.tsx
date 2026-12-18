"use client";

/**
 * C6 on the Dashboard: three or four lines about the pay period that just
 * closed. Rendered from the cached recap when there is one; otherwise asked
 * for once after the page has rendered (generateRecapAction), so the page
 * never waits on it. Nothing shows when AI is off, the period had no money
 * in or out, or no recap could be written - the Dashboard is then as before.
 */
import { useEffect, useRef, useState } from "react";

import { AiLabel } from "@/components/ai/ai-suggestion";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { getDictionary, type Locale } from "@/lib/i18n";
import { generateRecapAction } from "@/server/actions/ai";

export function PeriodRecapCard({
  initial,
  ask,
  locale,
}: {
  initial: { period: string; lines: string[] } | null;
  /** Whether to ask for a recap when none is cached (AI on, and the closed period had activity). */
  ask: boolean;
  locale: Locale;
}) {
  const t = getDictionary(locale).ai;
  const [recap, setRecap] = useState(initial);
  const asked = useRef(false);
  useEffect(() => {
    if (recap || !ask || asked.current) return;
    asked.current = true;
    void generateRecapAction()
      .then((result) => {
        if (result.ok) setRecap({ period: result.period, lines: result.lines });
      })
      .catch(() => undefined);
  }, [recap, ask]);
  if (!recap) return null;
  return (
    <Card size="sm" data-ai-recap>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
          <span>{t.recapTitle(recap.period)}</span>
          <AiLabel locale={locale} />
        </CardTitle>
      </CardHeader>
      <CardContent>
        <ul className="space-y-1 text-sm">
          {recap.lines.map((line, index) => (
            <li key={index}>{line}</li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}
