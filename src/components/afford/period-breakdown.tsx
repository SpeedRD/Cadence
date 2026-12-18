"use client";

import { ChevronDown } from "lucide-react";
import { useId, useState, type ReactNode } from "react";

import { formatMoney } from "@/lib/currency";
import { formatDate, formatPeriodShort } from "@/lib/date-format";
import { getDictionary, type Locale } from "@/lib/i18n";
import { cn } from "@/lib/utils";

import type { BreakdownLine, CashBreakdown, CheckBreakdown, PeriodBreakdown } from "@/lib/afford-breakdown";

/** One line of the sum: the label (and a hint) on the left, the signed figure on the right. */
function SumRow({ label, hint, figure, children }: { label: ReactNode; hint?: ReactNode; figure: ReactNode; children?: ReactNode }) {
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

/** "− DOP 21,900.00" / "+ DOP 500.00" / "DOP 25,000.00": the sign the sum reads it with, then the amount. */
function signed(line: BreakdownLine, currency: string): string {
  const amount = formatMoney(line.amount, currency);
  if (line.key === "income" || (line.key === "balance" && line.sign > 0)) return amount;
  return `${line.sign < 0 ? "−" : "+"} ${amount}`;
}

/**
 * One pay period's deciding check as a short sum, with the other check as a
 * line under it (src/lib/afford-breakdown.ts). Shared by Afford's results and
 * the From Afford badge on the Recurring page. Every figure is the
 * breakdown's own; this only words and lays them out.
 */
export function PeriodBreakdownView({
  breakdown,
  locale,
  showPeriod = true,
  className,
}: {
  breakdown: PeriodBreakdown;
  locale: Locale;
  /** Whether to name the period in the header (a caller that titles it already passes false). */
  showPeriod?: boolean;
  className?: string;
}) {
  const t = getDictionary(locale).afford;
  const check: CheckBreakdown = breakdown.deciding;
  const other = breakdown.other;
  const [listOpen, setListOpen] = useState(false);
  const listId = useId();
  const recorded = !check.lines.some((line) => line.key === "purchase");

  const incomeHint = check.confirmed
    ? t.breakdownIncomeConfirmed
    : check.check === "account" && check.incomeBasis === "none"
      ? t.breakdownIncomeNone
      : t.breakdownIncomeAverage;

  const label = (line: BreakdownLine): string => {
    switch (line.key) {
      case "income":
        return t.breakdownIncome;
      case "oneOff":
        return t.breakdownOneOff;
      case "carryover":
        return t.breakdownCarryover;
      case "scheduled":
        return t.breakdownScheduled(check.scheduled.length);
      case "essential":
        return t.breakdownEssential;
      case "purchase":
        return t.breakdownPurchase;
      case "buffer":
        return t.breakdownBuffer;
      case "cap":
        return t.breakdownCap;
      case "balance":
        return t.breakdownBalance;
      case "expectedPay":
        return t.breakdownExpectedPay;
      case "earlier":
        return t.breakdownEarlier;
      case "spent":
        return t.breakdownSpent;
      case "goalOutside":
        return t.breakdownGoalOutside;
    }
  };

  const result = check.passes
    ? t.breakdownFits(formatMoney(check.after, check.currency))
    : t.breakdownShort(formatMoney(check.shortfall, check.currency));
  const otherLine =
    other.check === "account"
      ? t.breakdownOtherAccount(other.accountName, formatMoney(other.passes ? other.after : other.shortfall, other.currency), other.passes)
      : t.breakdownOtherAll(formatMoney(other.passes ? other.after : other.shortfall, other.currency), other.passes);

  return (
    <div className={cn("space-y-3", className)} data-breakdown={breakdown.key} data-check={check.check}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
        {showPeriod ? <p className="text-sm font-medium">{formatPeriodShort(breakdown.period, locale)}</p> : null}
        <p className="text-badge text-muted-foreground">
          {check.check === "account" ? t.breakdownCheckedAccount(check.accountName) : t.breakdownCheckedAll}
          {check.check === "account" && check.currency !== other.currency ? ` · ${t.breakdownCurrencyNote(check.currency)}` : null}
        </p>
      </div>

      <dl className="space-y-1.5">
        {check.lines.map((line) =>
          line.key === "scheduled" ? (
            <SumRow
              key={line.key}
              label={
                check.scheduled.length > 0 ? (
                  <button
                    type="button"
                    className="-my-1 inline-flex items-center gap-1 rounded-sm py-1 text-left underline decoration-dotted underline-offset-4 hover:text-foreground max-sm:min-h-11"
                    aria-expanded={listOpen}
                    aria-controls={listId}
                    onClick={() => setListOpen((open) => !open)}
                  >
                    {label(line)}
                    <ChevronDown aria-hidden className={cn("size-3.5 shrink-0 transition-transform", listOpen && "rotate-180")} />
                    <span className="sr-only">{listOpen ? t.breakdownScheduledHide : t.breakdownScheduledShow}</span>
                  </button>
                ) : (
                  label(line)
                )
              }
              hint={check.scheduled.length === 0 ? t.breakdownScheduledNone : undefined}
              figure={signed(line, check.currency)}
            >
              {listOpen && check.scheduled.length > 0 ? (
                <ul id={listId} className="mt-1.5 space-y-1 border-l-2 border-border/70 pl-3">
                  {check.scheduled.map((payment, index) => (
                    <li key={`${payment.name}-${payment.date?.toString() ?? "goal"}-${index}`} className="flex items-baseline justify-between gap-3 text-hint text-muted-foreground">
                      <span className="min-w-0">
                        <span className="text-foreground">
                          {payment.kind === "goal" ? t.breakdownGoal(payment.name) : payment.name}
                        </span>
                        {payment.date ? ` · ${formatDate(payment.date, locale)}` : null}
                        {payment.estimated ? ` · ${t.breakdownEstimated}` : null}
                      </span>
                      <span className="figure shrink-0">{formatMoney(payment.amount, payment.currency)}</span>
                    </li>
                  ))}
                </ul>
              ) : null}
            </SumRow>
          ) : (
            <SumRow
              key={line.key}
              label={label(line)}
              hint={line.key === "income" ? incomeHint : line.key === "spent" ? t.breakdownSpentHint : undefined}
              figure={signed(line, check.currency)}
            />
          ),
        )}
        <div className="border-t border-border/70 pt-2">
          <div className="flex items-start justify-between gap-3">
            <dt className="min-w-0 text-sm font-medium">
              {t.breakdownLeft}
              {!recorded ? <span className="block text-badge font-normal text-muted-foreground">{t.breakdownLeftBeforeAfter}</span> : null}
            </dt>
            <dd className="shrink-0 text-right">
              {!recorded ? (
                <span className="figure figure-sm text-hint text-muted-foreground">
                  {formatMoney(check.before, check.currency)} →{" "}
                </span>
              ) : null}
              <span className={cn("figure text-sm", check.passes ? "text-[var(--good)]" : "text-[var(--critical)]")}>
                {formatMoney(check.after, check.currency)}
              </span>
            </dd>
          </div>
          <p
            className={cn("mt-1 text-right text-sm font-medium", check.passes ? "text-[var(--good)]" : "text-[var(--critical)]")}
            data-result
          >
            {result}
          </p>
        </div>
      </dl>

      <p className="text-hint text-muted-foreground" data-other-check={other.check}>
        {otherLine}
      </p>

      {breakdown.cash ? <CashSum cash={breakdown.cash} locale={locale} /> : null}
    </div>
  );
}

/** A toggled list of the flows behind one cash line. */
function FlowList({ id, flows, currency, locale }: { id: string; flows: CashBreakdown["flows"]; currency: string; locale: Locale }) {
  return (
    <ul id={id} className="mt-1.5 space-y-1 border-l-2 border-border/70 pl-3">
      {flows.map((flow, index) => (
        <li key={`${flow.name}-${flow.date.toISOString()}-${index}`} className="flex items-baseline justify-between gap-3 text-hint text-muted-foreground">
          <span className="min-w-0">
            <span className="text-foreground">{flow.name}</span> · {formatDate(flow.date, locale)}
          </span>
          <span className="figure shrink-0">{formatMoney(Math.abs(flow.amount), currency)}</span>
        </li>
      ))}
    </ul>
  );
}

/** The underlined button that opens a cash line's list. */
function ListToggle({ label, open, controls, onToggle, t }: { label: string; open: boolean; controls: string; onToggle: () => void; t: ReturnType<typeof getDictionary>["afford"] }) {
  return (
    <button
      type="button"
      className="-my-1 inline-flex items-center gap-1 rounded-sm py-1 text-left underline decoration-dotted underline-offset-4 hover:text-foreground max-sm:min-h-11"
      aria-expanded={open}
      aria-controls={controls}
      onClick={onToggle}
    >
      {label}
      <ChevronDown aria-hidden className={cn("size-3.5 shrink-0 transition-transform", open && "rotate-180")} />
      <span className="sr-only">{open ? t.breakdownScheduledHide : t.breakdownScheduledShow}</span>
    </button>
  );
}

/**
 * Whether the paying account can pay (A1, fix 3): on the date - its balance
 * today, the pay expected by then, the payments due by then, this
 * purchase's earlier payments, this one and the buffer (cashBreakdown's
 * lines) - and after it, to the end of the pay period and the account's next
 * pay: the payments due after the date, the pay expected, the purchase's
 * later payments and the lowest balance the account reaches. In the
 * account's currency.
 */
function CashSum({ cash, locale }: { cash: CashBreakdown; locale: Locale }) {
  const t = getDictionary(locale).afford;
  const [listOpen, setListOpen] = useState(false);
  const [afterOpen, setAfterOpen] = useState(false);
  const listId = useId();
  const afterId = useId();
  const payments = cash.flows.filter((flow) => flow.kind === "payment");
  const window = cash.window;
  const afterPayments = window.flows.filter((flow) => flow.kind === "payment");
  const dateLabel = formatDate(cash.date, locale);
  const lowestDate = formatDate(window.lowest.date, locale);
  const aboveBuffer = window.lowest.balance - cash.buffer;
  const tone = cash.status === "ok" ? "text-[var(--good)]" : cash.status === "dip" ? "text-[var(--warning)]" : "text-[var(--critical)]";
  const label = (line: BreakdownLine): string => {
    switch (line.key) {
      case "balance":
        return t.breakdownBalance;
      case "expectedPay":
        return t.breakdownExpectedPay;
      case "scheduled":
        return t.breakdownCashScheduled(payments.length);
      case "earlier":
        return t.breakdownEarlier;
      case "purchase":
        return t.breakdownPurchase;
      case "buffer":
        return t.breakdownBuffer;
      default:
        return "";
    }
  };
  const result =
    cash.status === "ok"
      ? t.cashOk(formatMoney(aboveBuffer, cash.currency), lowestDate)
      : cash.status === "dip"
        ? t.cashDip(formatMoney(cash.belowBuffer, cash.currency), lowestDate)
        : cash.left < 0
          ? t.breakdownCashShort(formatMoney(cash.shortfall, cash.currency))
          : t.cashShortAfter(formatMoney(cash.shortfall, cash.currency), formatDate(cash.shortDate, locale));
  return (
    <div className="space-y-2 border-t border-border/70 pt-3" data-cash-check data-passes={cash.passes} data-cash-status={cash.status}>
      <p className="text-badge text-muted-foreground">{t.breakdownCash(cash.accountName, dateLabel)}</p>
      <dl className="space-y-1.5">
        {cash.lines.map((line) =>
          line.key === "scheduled" && payments.length > 0 ? (
            <SumRow
              key={line.key}
              label={<ListToggle label={label(line)} open={listOpen} controls={listId} onToggle={() => setListOpen((open) => !open)} t={t} />}
              figure={signed(line, cash.currency)}
            >
              {listOpen ? <FlowList id={listId} flows={payments} currency={cash.currency} locale={locale} /> : null}
            </SumRow>
          ) : (
            <SumRow key={line.key} label={label(line)} figure={signed(line, cash.currency)} />
          ),
        )}
        <div className="border-t border-border/70 pt-2">
          <div className="flex items-start justify-between gap-3">
            <dt className="min-w-0 text-sm font-medium">{t.breakdownCashLeftOnDate(dateLabel)}</dt>
            <dd className={cn("figure shrink-0 text-right text-sm", cash.left >= 0 ? "text-[var(--good)]" : "text-[var(--critical)]")}>
              {formatMoney(cash.left, cash.currency)}
            </dd>
          </div>
        </div>
      </dl>

      <div className="space-y-1.5 pt-1" data-cash-window>
        <p className="text-badge text-muted-foreground">
          {window.nextPayday && window.nextPayday.getTime() >= window.end.getTime()
            ? t.cashWindowUntilPay(formatDate(window.nextPayday, locale))
            : t.cashWindowUntilEnd(formatDate(window.end, locale))}
        </p>
        <dl className="space-y-1.5">
          {afterPayments.length > 0 ? (
            <SumRow
              label={<ListToggle label={t.cashWindowPayments(dateLabel, afterPayments.length)} open={afterOpen} controls={afterId} onToggle={() => setAfterOpen((open) => !open)} t={t} />}
              figure={`− ${formatMoney(window.payments, cash.currency)}`}
            >
              {afterOpen ? <FlowList id={afterId} flows={afterPayments} currency={cash.currency} locale={locale} /> : null}
            </SumRow>
          ) : (
            <p className="text-hint text-muted-foreground">{t.cashWindowNoPayments(dateLabel)}</p>
          )}
          {window.expectedPay > 0 ? (
            <SumRow
              label={t.cashWindowPay}
              hint={window.flows.filter((flow) => flow.kind === "income").map((flow) => formatDate(flow.date, locale)).join(", ")}
              figure={`+ ${formatMoney(window.expectedPay, cash.currency)}`}
            />
          ) : null}
          {window.later > 0 ? <SumRow label={t.cashWindowLater} figure={`− ${formatMoney(window.later, cash.currency)}`} /> : null}
          <SumRow label={t.cashWindowLowest} hint={t.cashWindowLowestOn(lowestDate)} figure={formatMoney(window.lowest.balance, cash.currency)} />
          <div className="border-t border-border/70 pt-2">
            <div className="flex items-start justify-between gap-3">
              <dt className="min-w-0 text-sm font-medium">{t.cashWindowAboveBuffer}</dt>
              <dd className={cn("figure shrink-0 text-right text-sm", tone)}>{formatMoney(aboveBuffer, cash.currency)}</dd>
            </div>
            <p className={cn("mt-1 text-right text-sm font-medium", tone)} data-cash-result>
              {result}
            </p>
          </div>
        </dl>
      </div>
    </div>
  );
}
