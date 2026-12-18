"use client";

import { CheckCircle2, MoreHorizontal, Pause, Pencil, Play, Trash2 } from "lucide-react";
import { Popover as PopoverPrimitive } from "radix-ui";
import { useEffect, useState, useTransition, type ReactNode } from "react";
import { toast } from "sonner";

import { PeriodBreakdownView } from "@/components/afford/period-breakdown";
import { ConfirmDelete } from "@/components/form/confirm-delete";
import type { Option } from "@/components/form/selects";
import { RecurringDialog } from "@/components/recurring/recurring-dialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { formatMoney } from "@/lib/currency";
import { formatRelativeDays, toISODate } from "@/lib/date";
import { formatDate, formatDayMonth, formatPeriodShort } from "@/lib/date-format";
import { getDictionary, type Locale } from "@/lib/i18n";
import { labelFor } from "@/lib/labels";
import { isFinishedPlan } from "@/lib/recurring";
import {
  deleteRecurringAction,
  markPaidOffAction,
  toggleRecurringAction,
} from "@/server/actions/recurring";
import { recurringItemAnchor } from "@/lib/recurring-anchor";
import { cn } from "@/lib/utils";

import type { PeriodBreakdown } from "@/lib/afford-breakdown";
import type { AffordViability } from "@/lib/afford-tracking";
import type { RecurringRow } from "@/lib/data/recurring";

/** Below `sm` (the app's phone layout), tracked so the badge opens a bottom sheet there and a popover above it. */
function usePhone(): boolean {
  const [phone, setPhone] = useState(false);
  useEffect(() => {
    const query = window.matchMedia("(width < 40rem)");
    const update = () => setPhone(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  return phone;
}

/**
 * Opens a plan's breakdown from its badge: a popover anchored to the badge
 * from `sm` up, the app's bottom sheet (DialogContent below `sm`) on a phone.
 * The badge keeps its look; on a phone its hit area grows to 44px tall
 * around it.
 */
function BreakdownTrigger({
  breakdown,
  rowName,
  locale,
  children,
}: {
  breakdown: PeriodBreakdown;
  rowName: string;
  locale: Locale;
  children: ReactNode;
}) {
  const phone = usePhone();
  const [open, setOpen] = useState(false);
  const t = getDictionary(locale).recurring;
  const title = t.viabilityBreakdownTitle(rowName, formatPeriodShort(breakdown.period, locale));
  const trigger = (
    <button
      type="button"
      aria-label={t.viabilityBreakdownOpen(rowName)}
      aria-haspopup="dialog"
      aria-expanded={open}
      onClick={phone ? () => setOpen(true) : undefined}
      className="relative cursor-pointer rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring max-sm:after:absolute max-sm:after:-inset-x-1 max-sm:after:-inset-y-[13px] max-sm:after:content-['']"
      data-viability-trigger
    >
      {children}
    </button>
  );
  if (phone) {
    return (
      <>
        {trigger}
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{title}</DialogTitle>
              <DialogDescription className="sr-only">{t.viabilityBreakdownOpen(rowName)}</DialogDescription>
            </DialogHeader>
            <PeriodBreakdownView breakdown={breakdown} locale={locale} showPeriod={false} />
          </DialogContent>
        </Dialog>
      </>
    );
  }
  return (
    <PopoverPrimitive.Root open={open} onOpenChange={setOpen}>
      <PopoverPrimitive.Trigger asChild>{trigger}</PopoverPrimitive.Trigger>
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content
          align="start"
          sideOffset={6}
          collisionPadding={12}
          aria-label={title}
          className="z-50 max-h-(--radix-popover-content-available-height) w-96 max-w-[calc(100vw-2rem)] overflow-y-auto rounded-lg bg-popover p-4 text-popover-foreground shadow-md ring-1 ring-foreground/10 duration-100 data-[side=bottom]:slide-in-from-top-2 data-[side=top]:slide-in-from-bottom-2 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95"
        >
          <p className="mb-3 text-sm font-medium">{title}</p>
          <PeriodBreakdownView breakdown={breakdown} locale={locale} showPeriod={false} />
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
}

/**
 * The tracker's one-line verdict on a plan recorded from Afford (see
 * summarizeAffordViability): green while every remaining payment still
 * passes, otherwise the first period that falls short and by how much. The
 * hint says which of Afford's two checks it was; with a breakdown, tapping
 * the badge opens it.
 */
function ViabilityBadge({
  viability,
  breakdown,
  rowName,
  accountName,
  locale,
  t,
}: {
  viability: AffordViability;
  breakdown?: PeriodBreakdown;
  rowName: string;
  accountName: string | null;
  locale: Locale;
  t: ReturnType<typeof getDictionary>["recurring"];
}) {
  const pill =
    viability.status === "on_track" ? (
      <span
        className="block rounded-full bg-[var(--good)]/12 px-1.5 py-0.5 text-badge font-medium text-[var(--good)] max-sm:whitespace-nowrap"
        title={t.stillOnTrackHint}
      >
        {t.stillOnTrack}
      </span>
    ) : (
      <span
        className="block rounded-full bg-[var(--critical)]/10 px-1.5 py-0.5 text-badge font-medium text-[var(--critical)] max-sm:whitespace-nowrap"
        title={viability.check === "account" ? t.shortByAccountHint(accountName ?? "") : t.shortByFlexibleHint}
      >
        {t.shortBy(formatMoney(viability.shortfall, viability.currency), formatPeriodShort(viability.period, locale))}
      </span>
    );
  return breakdown ? (
    <BreakdownTrigger breakdown={breakdown} rowName={rowName} locale={locale}>
      {pill}
    </BreakdownTrigger>
  ) : (
    pill
  );
}

export function RecurringList({
  rows,
  categories,
  accounts,
  goals,
  displayCurrency,
  today,
  locale,
  viability,
  breakdowns,
}: {
  rows: RecurringRow[];
  categories: Option[];
  accounts: Option[];
  goals: Option[];
  displayCurrency: string;
  today: Date;
  locale: Locale;
  /** By row id, for the From Afford section only; a row without an entry (paused, finished, no active account) shows no verdict. */
  viability?: Record<string, AffordViability>;
  /** By row id: what each From Afford badge opens (recordedPlanBreakdown). */
  breakdowns?: Record<string, PeriodBreakdown>;
}) {
  const [editing, setEditing] = useState<RecurringRow | null>(null);
  const [deleting, setDeleting] = useState<RecurringRow | null>(null);
  const [togglePending, startTransition] = useTransition();
  const t = getDictionary(locale).recurring;
  const common = getDictionary(locale).common;

  const runRowAction = (
    row: RecurringRow,
    action: typeof toggleRecurringAction,
  ) => {
    startTransition(async () => {
      const formData = new FormData();
      formData.set("id", row.id);
      const result = await action(null, formData);
      if (result?.error) toast.error(result.error);
      else if (result?.message) toast.success(result.message);
    });
  };
  const toggle = (row: RecurringRow) => runRowAction(row, toggleRecurringAction);
  const markPaidOff = (row: RecurringRow) => runRowAction(row, markPaidOffAction);

  return (
    <>
      <ul className="divide-y divide-border/70">
        {rows.map((row) => (
          <li
            key={row.id}
            id={recurringItemAnchor(row.id)}
            className={cn(
              "flex scroll-mt-20 items-center gap-3 py-3 first:pt-0 last:pb-0 target:bg-muted/50",
              !row.active && "opacity-55",
            )}
          >
            {/* Below sm the name takes line 1 in full and the pills lead the
                meta line as one nowrap group: the title row and the meta
                paragraph dissolve (display: contents) so the pill group and
                the meta text share one inline flow. From sm up the pill
                group dissolves instead and the row is its desktop self. */}
            <div className="min-w-0 flex-1 max-sm:text-xs">
              <div className="flex items-center gap-2 max-sm:contents">
                <span className="truncate text-sm font-medium max-sm:block max-sm:break-words max-sm:whitespace-normal">
                  {row.name}
                </span>
                <span className="contents max-sm:me-1.5 max-sm:inline-flex max-sm:flex-wrap max-sm:gap-1 max-sm:empty:hidden">
                  {!row.active ? (
                    <span className="rounded-full bg-foreground/8 px-1.5 py-0.5 text-badge text-muted-foreground max-sm:whitespace-nowrap">
                      {isFinishedPlan(row) ? t.finished : t.paused}
                    </span>
                  ) : null}
                  {row.active && row.remainingOccurrences !== null ? (
                    <span className="shrink-0 whitespace-nowrap rounded-full bg-primary/12 px-1.5 py-0.5 text-badge font-medium text-primary">
                      {t.paymentsLeft(row.remainingOccurrences)}
                    </span>
                  ) : null}
                  {viability?.[row.id] ? (
                    <ViabilityBadge
                      viability={viability[row.id]}
                      breakdown={breakdowns?.[row.id]}
                      rowName={row.name}
                      accountName={row.accountName}
                      locale={locale}
                      t={t}
                    />
                  ) : null}
                  {row.active && row.needs === "goal_achieved" ? (
                    <span
                      className="rounded-full bg-primary/12 px-1.5 py-0.5 text-badge font-medium text-primary max-sm:whitespace-nowrap"
                      title={t.goalReachedHint}
                    >
                      {t.goalReached}
                    </span>
                  ) : row.active && row.needs ? (
                    <span
                      className="rounded-full bg-destructive/10 px-1.5 py-0.5 text-badge font-medium text-destructive max-sm:whitespace-nowrap"
                      title={t.needsHint}
                    >
                      {row.needs === "account" ? t.needsAccount : t.needsGoal}
                    </span>
                  ) : null}
                </span>
              </div>
              <p className="text-hint text-muted-foreground max-sm:contents">
                {labelFor(common.frequencyLabels, row.frequency)} · {t.nextLabel}{" "}
                {formatDate(row.nextDate, locale)}
                {row.active ? ` (${formatRelativeDays(today, row.nextDate, common)})` : ""}
                {row.categoryName ? ` · ${row.categoryName}` : ""}
                {row.accountName ? ` · ${row.accountName}` : ""}
                {row.goalName ? ` · ${row.goalName}` : ""}
              </p>
              {/* Deposits set aside for its upcoming charges
                  (src/lib/earmarks.ts): already off what each one asks of
                  the plan, here and in the tracker's verdict. */}
              {row.covered.map((part) => (
                <p
                  key={`${toISODate(part.dueDate)}:${part.transactionId}:${part.currency}`}
                  className="text-hint text-muted-foreground max-sm:block"
                >
                  {t.coveredOn(
                    formatDayMonth(part.dueDate, locale),
                    common.coveredBy(
                      formatMoney(part.amount, part.currency),
                      part.depositLabel ?? common.depositOf(formatDayMonth(part.depositDate, locale)),
                    ),
                  )}
                </p>
              ))}
            </div>

            <div className="text-right">
              <p className="figure text-sm">
                {formatMoney(row.displayAmount, displayCurrency)}
              </p>
              {row.currency !== displayCurrency ? (
                <p className="figure figure-sm text-hint text-muted-foreground">
                  {formatMoney(row.amount, row.currency)}
                </p>
              ) : null}
            </div>

            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label={t.actionsFor(row.name)}
                >
                  <MoreHorizontal className="size-3.5" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onSelect={() => setEditing(row)}>
                  <Pencil className="size-3.5" />
                  {common.edit}
                </DropdownMenuItem>
                {isFinishedPlan(row) ? (
                  // A finished plan needs new Payments left (Edit) before it
                  // can run again; toggleRecurringAction refuses otherwise.
                  <DropdownMenuItem disabled>
                    <CheckCircle2 className="size-3.5" />
                    {t.finishedResumeHint}
                  </DropdownMenuItem>
                ) : (
                  <DropdownMenuItem disabled={togglePending} onSelect={() => toggle(row)}>
                    {row.active ? (
                      <>
                        <Pause className="size-3.5" />
                        {t.pause}
                      </>
                    ) : (
                      <>
                        <Play className="size-3.5" />
                        {t.resume}
                      </>
                    )}
                  </DropdownMenuItem>
                )}
                {row.active && row.remainingOccurrences !== null && row.remainingOccurrences > 0 ? (
                  <DropdownMenuItem disabled={togglePending} onSelect={() => markPaidOff(row)}>
                    <CheckCircle2 className="size-3.5" />
                    {t.markPaidOff}
                  </DropdownMenuItem>
                ) : null}
                <DropdownMenuItem
                  variant="destructive"
                  onSelect={() => setDeleting(row)}
                >
                  <Trash2 className="size-3.5" />
                  {common.delete}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </li>
        ))}
      </ul>

      {editing ? (
        <RecurringDialog
          categories={categories}
          accounts={accounts}
          goals={goals}
          open
          onOpenChange={(next) => !next && setEditing(null)}
          today={today}
          locale={locale}
          values={{
            id: editing.id,
            name: editing.name,
            amount: editing.amount,
            currency: editing.currency,
            frequency: editing.frequency,
            kind: editing.kind,
            nextDate: toISODate(editing.nextDate),
            secondAnchorDay: editing.secondAnchorDay,
            updatedAt: editing.updatedAt.toISOString(),
            categoryId: editing.categoryId ?? "none",
            accountId: editing.accountId,
            goalId: editing.goalId,
            note: editing.note,
            active: editing.active,
            remainingOccurrences: editing.remainingOccurrences,
            isTaxedTransfer: editing.isTaxedTransfer,
          }}
        />
      ) : null}

      {deleting ? (
        <ConfirmDelete
          open
          onOpenChange={(next) => !next && setDeleting(null)}
          id={deleting.id}
          action={deleteRecurringAction}
          title={t.deleteItemTitle(deleting.name)}
          description={t.stopsCounting}
          confirmLabel={common.delete}
          keepLabel={common.keepIt}
          deletedMessage={t.itemDeleted}
        />
      ) : null}
    </>
  );
}
