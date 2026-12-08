"use client";

import { XIcon } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";

import { PaydayCheckinDialog } from "@/components/payday/payday-checkin-dialog";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { formatMoney, type RateTable } from "@/lib/currency";
import { formatPeriodLong, formatPeriodShort } from "@/lib/date-format";
import type { PaydayCheckinDraft } from "@/lib/data/payday";
import { getDictionary, type Locale } from "@/lib/i18n";
import { overAllocation, roomLines, type RoomLine } from "@/lib/flexible-room";
import { summarizePaydayDraft } from "@/lib/payday";
import { cn } from "@/lib/utils";
import { dismissPaydayPromptAction } from "@/server/actions/payday";

/**
 * Shows either the "not confirmed yet" prompt (with a dismiss that only
 * suppresses today's auto-open, never the card itself) or, once this period's
 * check-in is confirmed, a compact read-only summary with a way to reopen and
 * revise the plan - the dialog pre-fills from the confirmed check-in either way.
 */
export function PaydayCheckinCard({
  draft,
  rates,
  locale,
  shouldAutoOpen,
  room = null,
}: {
  draft: PaydayCheckinDraft;
  rates: RateTable;
  locale: Locale;
  shouldAutoOpen: boolean;
  /**
   * The confirmed period's flexible room (K4, src/lib/data/flexible-room.ts):
   * what was confirmed - its paycheck, buffer, carryover, goal plan and
   * essentials - against the period's whole commitments, in the display
   * currency. Null falls back to the draft's own figures.
   */
  room?: {
    income: number;
    /** One-off income received in the period (K4), live; absent reads as 0. */
    oneOffIncome?: number;
    carryover: number;
    buffer: number;
    commitments: number;
    goalPlan: number;
    cap: number;
    available: number;
    flexibleBudgeted: number;
    essential: number;
    unallocated: number;
    cushion: number;
  } | null;
}) {
  const t = getDictionary(locale).payday;
  const [open, setOpen] = useState(shouldAutoOpen);

  if (draft.isEditingConfirmed) {
    const drafted = room ? null : summarizePaydayDraft(draft, rates);
    const figures = room ?? {
      income: drafted!.room.income,
      oneOffIncome: drafted!.room.oneOffIncome,
      carryover: drafted!.room.carryover,
      buffer: drafted!.room.buffer,
      commitments: drafted!.room.commitments,
      goalPlan: drafted!.room.goalPlan,
      cap: drafted!.room.cap,
      available: drafted!.available,
      flexibleBudgeted: drafted!.flexibleTotal,
      essential: drafted!.essentialFixedTotal,
      unallocated: Math.max(0, drafted!.available - drafted!.flexibleTotal),
      cushion: drafted!.room.cushion,
    };
    const money = (amount: number) => formatMoney(amount, draft.displayCurrency);
    // The plan's room as its own sum (roomLines): income - buffer -
    // scheduled - goals ... = available for flexible categories.
    const lines = roomLines(figures);
    const lineLabel = (line: RoomLine): string => {
      switch (line.key) {
        case "income":
          return t.summaryIncome;
        case "oneOff":
          return t.summaryOneOffIncome;
        case "carryover":
          return t.summaryCarryover;
        case "buffer":
          return t.summaryBuffer;
        case "scheduled":
          return t.summaryScheduled;
        case "goals":
          return t.summaryGoals;
        case "essential":
          return t.summaryEssential;
        case "cap":
          return t.summaryReconciliationCap;
      }
    };
    const over = overAllocation(figures.flexibleBudgeted, figures.available);
    const adjustment = draft.carryoverAdjustment;

    return (
      <Card size="sm">
        <CardHeader>
          <CardTitle>{t.wizardTitle(formatPeriodLong(draft.period, locale))}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <dl className="max-w-md space-y-1 text-sm" data-checkin-sum>
            {lines.map((line) => (
              <div key={line.key} className="flex justify-between gap-3">
                <dt className="min-w-0 text-muted-foreground">{lineLabel(line)}</dt>
                <dd className="figure shrink-0 whitespace-nowrap">
                  {line.key === "income" ? "" : line.sign < 0 ? "− " : "+ "}
                  {money(line.amount)}
                </dd>
              </div>
            ))}
            <div className="flex justify-between gap-3 border-t border-border/70 pt-1 font-medium">
              <dt className="min-w-0">{t.summaryAvailable}</dt>
              <dd className={cn("figure shrink-0 whitespace-nowrap", figures.available < 0 && "text-[var(--critical)]")}>{money(figures.available)}</dd>
            </div>
          </dl>
          <div className="space-y-0.5 text-sm" data-checkin-allocation>
            <p>{t.summaryAllocated(money(figures.flexibleBudgeted), money(figures.available))}</p>
            {over > 0 ? (
              <p className="font-medium text-[var(--warning)]" data-over-allocated>
                {t.summaryOverAllocated(money(over))}
              </p>
            ) : figures.unallocated > 0 ? (
              <p className="text-muted-foreground">{t.summaryUnallocatedLeft(money(figures.unallocated))}</p>
            ) : null}
          </div>
          <p className="text-xs text-muted-foreground">
            {t.summaryCushion}: <span className="figure">{money(figures.cushion)}</span> - {t.summaryCushionHint}
          </p>
          {draft.incomeAdjustment ? (
            <p className="text-xs text-muted-foreground">
              {t.incomeAdjusted(formatMoney(draft.incomeAdjustment.by, draft.displayCurrency, { signDisplay: "always" }))}
            </p>
          ) : null}
          {adjustment ? (
            <p className="text-xs text-muted-foreground">
              {t.carryoverChanged(
                formatPeriodShort(adjustment.from, locale),
                money(adjustment.settled),
                money(adjustment.current),
                money(Math.abs(adjustment.by)),
                adjustment.by > 0,
              )}
            </p>
          ) : null}
          {figures.flexibleBudgeted === 0 && figures.essential === 0 ? (
            <p className="text-xs text-muted-foreground">
              {t.noAllocationsSavedNote}{" "}
              <Link href="/budgets" className="underline underline-offset-3 hover:text-foreground">
                {t.setBudgetsLink}
              </Link>
            </p>
          ) : null}
          <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
            {t.reviewConfirmedPlan}
          </Button>
        </CardContent>
        <PaydayCheckinDialog draft={draft} rates={rates} locale={locale} open={open} onOpenChange={setOpen} />
      </Card>
    );
  }

  const dismissForToday = async () => {
    const result = await dismissPaydayPromptAction(null);
    if (result?.error) toast.error(result.error);
  };

  // Below sm the prompt is one row - title, Start, and Not now as an x - so it
  // costs the phone Dashboard one row instead of pushing the hero figure toward
  // the fold. The description goes there: Step 1 of the wizard says the same.
  return (
    <Card size="sm" className="max-sm:flex-row max-sm:items-center">
      <CardHeader className="max-sm:min-w-0 max-sm:flex-1 max-sm:gap-0 max-sm:pe-0">
        <CardTitle>{t.bannerTitle}</CardTitle>
        <CardDescription className="max-sm:hidden">{t.bannerDescription}</CardDescription>
      </CardHeader>
      <CardContent className="flex gap-2 max-sm:ps-0">
        <Button size="sm" onClick={() => setOpen(true)}>
          {t.startCheckin}
        </Button>
        <Button size="sm" variant="ghost" className="max-sm:hidden" onClick={dismissForToday}>
          {t.dismissForToday}
        </Button>
        <Button
          size="icon-lg"
          variant="ghost"
          className="sm:hidden"
          aria-label={t.dismissForToday}
          onClick={dismissForToday}
        >
          <XIcon />
        </Button>
      </CardContent>
      <PaydayCheckinDialog draft={draft} rates={rates} locale={locale} open={open} onOpenChange={setOpen} />
    </Card>
  );
}
