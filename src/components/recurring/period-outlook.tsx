"use client";

import { ChevronDown } from "lucide-react";
import { useId, useState, type ReactNode } from "react";

import { Badge } from "@/components/ui/badge";
import { formatMoney } from "@/lib/currency";
import { formatDate, formatPeriodShort } from "@/lib/date-format";
import { getDictionary, type Locale } from "@/lib/i18n";
import { cn } from "@/lib/utils";

import type { OutlookLine, PeriodOutlook } from "@/lib/period-outlook";

type Dictionary = ReturnType<typeof getDictionary>["recurring"];

/** "− DOP 21,900.00" / "+ DOP 500.00" / "DOP 25,000.00": the sign the sum reads it with, then the amount. */
function signed(line: OutlookLine, currency: string): string {
  const amount = formatMoney(line.amount, currency);
  if (line.key === "income") return amount;
  return `${line.sign < 0 ? "−" : "+"} ${amount}`;
}

function Row({ label, hint, figure, children }: { label: ReactNode; hint?: ReactNode; figure: ReactNode; children?: ReactNode }) {
  return (
    <div>
      <div className="flex items-start justify-between gap-3">
        <dt className="min-w-0 text-sm">
          {label}
          {hint ? <span className="block text-badge text-muted-foreground">{hint}</span> : null}
        </dt>
        <dd className="figure shrink-0 text-right text-sm">{figure}</dd>
      </div>
      {children}
    </div>
  );
}

/** A subtotal that opens to its items: name, date and amount in each item's own currency. */
function SubtotalRow({ line, label, hint, currency, locale, t }: { line: OutlookLine; label: string; hint?: string; currency: string; locale: Locale; t: Dictionary }) {
  const [open, setOpen] = useState(false);
  const listId = useId();
  const items = line.items ?? [];
  return (
    <Row
      label={
        items.length > 0 ? (
          <button
            type="button"
            className="-my-1 inline-flex items-center gap-1 rounded-sm py-1 text-left underline decoration-dotted underline-offset-4 hover:text-foreground max-sm:min-h-11"
            aria-expanded={open}
            aria-controls={listId}
            onClick={() => setOpen((value) => !value)}
            data-outlook-toggle={line.key}
          >
            {label}
            <ChevronDown aria-hidden className={cn("size-3.5 shrink-0 transition-transform", open && "rotate-180")} />
            <span className="sr-only">{open ? t.outlookHide : t.outlookShow}</span>
          </button>
        ) : (
          label
        )
      }
      hint={hint}
      figure={signed(line, currency)}
    >
      {open && items.length > 0 ? (
        <ul id={listId} className="mt-1.5 space-y-1 border-l-2 border-border/70 pl-3" data-outlook-items={line.key}>
          {items.map((item, index) => (
            <li key={`${item.name}-${item.date?.toString() ?? "undated"}-${index}`} className="flex items-baseline justify-between gap-3 text-hint text-muted-foreground">
              <span className="min-w-0">
                <span className="text-foreground">{item.kind === "goal" ? t.outlookGoalItem(item.name) : item.name}</span>
                {item.date ? ` · ${formatDate(item.date, locale)}` : null}
                {item.estimated ? ` · ${t.outlookEstimated}` : null}
              </span>
              <span className="figure shrink-0">{formatMoney(item.amount, item.currency)}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </Row>
  );
}

/** One pay period of the outlook as a sum, with each account's own room under it. Every figure is the outlook's own. */
function OutlookPeriod({ outlook, current, locale }: { outlook: PeriodOutlook; current: boolean; locale: Locale }) {
  const t = getDictionary(locale).recurring;
  const currency = outlook.currency;
  const passes = outlook.left >= 0;

  const subtotal = (line: OutlookLine): { label: string; hint?: string } | null => {
    const count = line.items?.length ?? 0;
    switch (line.key) {
      case "payments":
        return { label: t.outlookPayments(count) };
      case "affordPlans":
        return { label: t.outlookAffordPlans(count) };
      case "contributions":
        return { label: t.outlookContributions(count) };
      case "goals":
        return { label: t.outlookGoals(count), hint: line.estimated ? t.outlookGoalsEstimated : outlook.confirmed ? t.outlookGoalsConfirmed : undefined };
      default:
        return null;
    }
  };
  const plain = (line: OutlookLine): string => {
    switch (line.key) {
      case "income":
        return t.outlookIncome;
      case "oneOff":
        return t.outlookOneOff;
      case "carryover":
        return t.outlookCarryover;
      case "essential":
        return t.outlookEssential;
      case "buffer":
        return t.outlookBuffer;
      case "cap":
        return t.outlookCap;
      default:
        return "";
    }
  };

  return (
    <section
      className="space-y-3 rounded-lg border border-border/70 p-3 sm:p-4"
      data-outlook-period={outlook.key}
      aria-label={formatPeriodShort(outlook.period, locale)}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-medium">{formatPeriodShort(outlook.period, locale)}</h3>
        <div className="flex gap-1.5">
          {current ? <Badge variant="secondary">{t.outlookCurrent}</Badge> : null}
          {outlook.confirmed ? <Badge variant="outline">{t.outlookConfirmed}</Badge> : null}
        </div>
      </div>

      <dl className="space-y-1.5">
        {outlook.lines.map((line) => {
          const sub = subtotal(line);
          if (sub) return <SubtotalRow key={line.key} line={line} label={sub.label} hint={sub.hint} currency={currency} locale={locale} t={t} />;
          return (
            <Row
              key={line.key}
              label={plain(line)}
              hint={line.key === "income" ? (outlook.confirmed ? t.outlookIncomeConfirmed : t.outlookIncomeAverage(outlook.incomePeriods)) : undefined}
              figure={signed(line, currency)}
            />
          );
        })}
        <div className="border-t border-border/70 pt-2">
          <div className="flex items-start justify-between gap-3">
            <dt className="min-w-0 text-sm font-medium">{t.outlookLeft}</dt>
            <dd className={cn("figure shrink-0 text-right text-sm", passes ? "text-[var(--good)]" : "text-[var(--critical)]")} data-outlook-left>
              {formatMoney(outlook.left, currency)}
            </dd>
          </div>
          <p className={cn("mt-1 text-right text-sm font-medium", passes ? "text-[var(--good)]" : "text-[var(--critical)]")} data-outlook-result>
            {passes ? t.outlookSpare(formatMoney(outlook.left, currency)) : t.outlookShort(formatMoney(-outlook.left, currency))}
          </p>
          {current && outlook.spentSoFar !== undefined && outlook.spentSoFar > 0 ? (
            <div className="mt-2 space-y-0.5 border-t border-dashed border-border/70 pt-2 text-hint" data-outlook-after-spending>
              <div className="flex items-start justify-between gap-3">
                <span className="min-w-0 text-muted-foreground">{t.outlookSpentSoFar}</span>
                <span className="figure shrink-0 text-right">{`− ${formatMoney(outlook.spentSoFar, currency)}`}</span>
              </div>
              <div className="flex items-start justify-between gap-3">
                <span className="min-w-0 font-medium">{t.outlookLeftAfterSpending}</span>
                <span className={cn("figure shrink-0 text-right font-medium", outlook.left - outlook.spentSoFar >= 0 ? "text-foreground" : "text-[var(--critical)]")}>
                  {formatMoney(Math.round((outlook.left - outlook.spentSoFar) * 100) / 100, currency)}
                </span>
              </div>
            </div>
          ) : null}
        </div>
      </dl>

      {outlook.accounts.length > 0 ? (
        <div className="space-y-1 border-t border-border/70 pt-2">
          <p className="text-badge text-muted-foreground">{t.outlookByAccount}</p>
          <ul className="space-y-0.5">
            {outlook.accounts.map((account) => (
              <li key={account.accountId} className="flex items-baseline justify-between gap-3 text-hint" data-outlook-account={account.accountId}>
                <span className="min-w-0 truncate text-muted-foreground">{account.name}</span>
                <span className={cn("figure shrink-0", account.left < 0 ? "text-[var(--critical)]" : "text-foreground")}>
                  {account.left < 0
                    ? t.outlookAccountShort(formatMoney(-account.left, account.currency))
                    : t.outlookAccountLeft(formatMoney(account.left, account.currency))}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}

/**
 * The Recurring page's "Next pay periods" (src/lib/period-outlook.ts): the
 * current pay period first, then the next ones. Read-only. Side by side on
 * wide screens; one card per period, stacked, on a phone.
 */
export function PeriodOutlookView({ periods, locale }: { periods: PeriodOutlook[]; locale: Locale }) {
  return (
    <div className="grid gap-3 md:grid-cols-2 2xl:grid-cols-4" data-outlook>
      {periods.map((outlook, index) => (
        <OutlookPeriod key={outlook.key} outlook={outlook} current={index === 0} locale={locale} />
      ))}
    </div>
  );
}
