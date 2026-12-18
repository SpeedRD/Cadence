"use client";

import { ChevronDown } from "lucide-react";
import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";

import { AffordAdvice } from "@/components/afford/afford-advice";
import { PeriodBreakdownView } from "@/components/afford/period-breakdown";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { checkInCoverage, MIN_INCOME_HISTORY_PERIODS, showsEssentialFixed } from "@/lib/afford";
import { formatMoney, formatMoneyCompact, formatRate } from "@/lib/currency";
import { formatDate, formatPeriodShort } from "@/lib/date-format";
import { getDictionary, type Locale } from "@/lib/i18n";
import { parsePeriodKey, periodInfo } from "@/lib/period";
import { cn } from "@/lib/utils";

import type { AffordSummary, AffordVerdict, PeriodVerdict } from "@/lib/afford";
import type { AffordRecordedPlan } from "@/lib/data/afford";

/** "before / after" pair: the before muted, the after coloured by whether it stayed on the right side of zero. Shared with the Recurring form's subscription room panel. */
export function BeforeAfter({
  before,
  after,
  currency,
  passes,
  format = formatMoney,
}: {
  before: number;
  after: number;
  currency: string;
  passes: boolean;
  /** How each figure is written; formatMoney unless the caller words it (Afford's summary writes a negative as "over"). */
  format?: (amount: number, currency: string) => string;
}) {
  return (
    <span className="flex flex-col items-end leading-tight">
      <span className="figure figure-sm text-hint text-muted-foreground">
        {format(before, currency)}
      </span>
      <span className={cn("figure", passes ? "text-[var(--good)]" : "text-[var(--critical)]")}>
        {format(after, currency)}
      </span>
    </span>
  );
}

function VerdictBadge({ passes, t }: { passes: boolean; t: ReturnType<typeof getDictionary>["afford"] }) {
  return passes ? (
    <Badge variant="secondary" className="text-[var(--good)]">
      {t.passes}
    </Badge>
  ) : (
    <Badge variant="destructive">{t.fails}</Badge>
  );
}

/**
 * Wraps a Table whose content may be wider than its box and fades whichever
 * edge has more table beyond it (the .scroll-fade rule in globals.css), so a
 * sideways scroll is visible instead of silent. Nothing changes while the
 * table fits.
 */
function ScrollFade({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ start: false, end: false });

  useEffect(() => {
    const scroller = ref.current?.querySelector<HTMLElement>('[data-slot="table-container"]');
    if (!scroller) return;
    const update = () => {
      const overflow = scroller.scrollWidth - scroller.clientWidth;
      const start = overflow > 1 && scroller.scrollLeft > 1;
      const end = overflow > 1 && scroller.scrollLeft < overflow - 1;
      setEdges((current) =>
        current.start === start && current.end === end ? current : { start, end },
      );
    };
    update();
    scroller.addEventListener("scroll", update, { passive: true });
    const observer = new ResizeObserver(update);
    observer.observe(scroller);
    if (scroller.firstElementChild) observer.observe(scroller.firstElementChild);
    return () => {
      scroller.removeEventListener("scroll", update);
      observer.disconnect();
    };
  }, []);

  return (
    <div
      ref={ref}
      className="scroll-fade"
      data-fade-start={edges.start || undefined}
      data-fade-end={edges.end || undefined}
    >
      {children}
    </div>
  );
}

/**
 * One labelled line of the summary: the label and its hint on the left, the
 * figures on the right. `wraps` is for a value that is a phrase rather than a
 * figure: the label keeps its width and the value wraps beside it.
 */
function SummaryRow({ label, hint, wraps = false, children }: { label: string; hint?: ReactNode; wraps?: boolean; children: ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-3">
      <dt className={cn("text-sm", wraps ? "shrink-0" : "min-w-0")}>
        {label}
        {hint ? <span className="block text-badge text-muted-foreground">{hint}</span> : null}
      </dt>
      <dd className={cn("text-right", wraps ? "min-w-0" : "shrink-0")}>{children}</dd>
    </div>
  );
}

/**
 * The verdict in plain words, directly under it: what is left to spend
 * until the next check-in once the purchase is in, per day, and the paying
 * account's own view. Every figure is the verdict's summary
 * (summarizeAfford); nothing is computed here but its wording.
 */
function AffordSummaryCard({
  summary,
  viable,
  locale,
  className,
}: {
  summary: AffordSummary;
  viable: boolean;
  locale: Locale;
  className?: string;
}) {
  const t = getDictionary(locale).afford;
  const future = summary.timing === "future";
  const periodLabel = formatPeriodShort(summary.period, locale);
  // A negative "left" is money spent over the plan, written as such.
  const left = (amount: number, currency: string) =>
    amount < 0 ? t.summaryOver(formatMoney(-amount, currency)) : formatMoney(amount, currency);

  let headline: string;
  if (!viable && summary.outcome === "cannot_pay" && summary.cannotPay) {
    headline = (summary.cannotPay.when === "after" ? t.cannotPayAfterSummary : t.cannotPaySummary)(
      summary.account.name,
      formatDate(summary.cannotPay.date, locale),
      formatMoney(summary.cannotPay.amount, summary.cannotPay.currency),
    );
  } else if (!viable && !summary.overPlan && summary.cashDip) {
    headline = t.cashDipSummary(
      summary.account.name,
      formatDate(summary.cashDip.date, locale),
      formatMoney(summary.cashDip.balance, summary.cashDip.currency),
      formatMoney(summary.cashDip.below, summary.cashDip.currency),
    );
  } else if (!viable && summary.overPlan) {
    headline = t.overPlanSummary(formatPeriodShort(summary.overPlan.period, locale), formatMoney(summary.overPlan.amount, summary.overPlan.currency));
  } else if (!viable && summary.shortfall && summary.largestFit) {
    const shortPeriod = formatPeriodShort(summary.shortfall.period, locale);
    const short = formatMoney(summary.shortfall.amount, summary.shortfall.currency);
    headline =
      summary.largestFit.amount > 0
        ? t.summaryNotViable(shortPeriod, short, formatMoney(summary.largestFit.amount, summary.largestFit.currency), summary.payments)
        : t.summaryNotViableNoFit(shortPeriod, short);
  } else if (summary.about.left < 0) {
    headline = t.summaryViableOver(formatMoneyCompact(-summary.about.left, summary.currency), future ? periodLabel : null);
  } else {
    const about = formatMoneyCompact(summary.about.left, summary.currency);
    const perDay = formatMoneyCompact(summary.about.perDay, summary.currency);
    headline = future
      ? t.summaryViableFuture(periodLabel, about, perDay, summary.days)
      : t.summaryViable(about, perDay, summary.days);
  }

  const payment = summary.firstPayment;
  return (
    <Card size="sm" className={className}>
      <CardHeader>
        <CardTitle>{t.summaryTitle}</CardTitle>
        <CardDescription className="text-foreground">{headline}</CardDescription>
      </CardHeader>
      <CardContent>
        <dl className="grid gap-3 sm:grid-cols-2 sm:gap-x-8">
          <SummaryRow label={t.summaryFirstPayment} wraps>
            <span className="figure text-sm">
              {payment.rate === null
                ? formatMoney(payment.accountAmount, payment.accountCurrency)
                : t.summaryConverted(
                    formatMoney(payment.amount, payment.currency),
                    formatMoney(payment.accountAmount, payment.accountCurrency),
                    formatRate(payment.rate, { minimumFractionDigits: 2 }),
                  )}
            </span>
          </SummaryRow>
          {summary.spent !== null ? (
            <SummaryRow label={t.summarySpentSoFar}>
              <span className="figure text-sm">{formatMoney(summary.spent, summary.currency)}</span>
            </SummaryRow>
          ) : null}
          <SummaryRow
            label={future ? t.summaryLeftInPeriod(periodLabel) : t.summaryLeftThisPeriod}
            hint={
              <>
                {t.summaryLeftHint(summary.basis === "projected", summary.spent !== null)}
                {summary.left.after > 0 ? (
                  <span className="block">
                    {t.summarySplit(
                      formatMoney(summary.split.after.inBudgets, summary.currency),
                      formatMoney(summary.split.after.noBudget, summary.currency),
                    )}
                  </span>
                ) : null}
              </>
            }
          >
            <BeforeAfter
              before={summary.left.before}
              after={summary.left.after}
              currency={summary.currency}
              passes={summary.left.after >= 0}
              format={left}
            />
          </SummaryRow>
          <SummaryRow
            label={t.summaryPerDay}
            hint={
              <>
                {t.summaryPerDayHint(summary.days, future)}
                {summary.split.before.noBudget > 0 || summary.split.after.noBudget > 0 ? (
                  <span className="block">{t.summaryPerDayNoBudget}</span>
                ) : null}
              </>
            }
          >
            <BeforeAfter
              before={summary.perDay.before}
              after={summary.perDay.after}
              currency={summary.currency}
              passes={summary.perDay.after >= 0}
              format={left}
            />
          </SummaryRow>
          <SummaryRow
            label={t.summaryAccount(summary.account.name)}
            hint={
              <>
                {t.summaryAccountHint(summary.account.payments)}
                <span className="block">
                  {t.summaryAccountBuffer(formatMoney(summary.account.buffer, summary.account.currency))}
                </span>
              </>
            }
          >
            <BeforeAfter
              before={summary.account.balance}
              after={summary.account.balanceAfter}
              currency={summary.account.currency}
              passes={summary.account.balanceAfter >= summary.account.buffer}
            />
          </SummaryRow>
        </dl>
        {summary.tightest ? (
          <p className="mt-3 text-sm text-muted-foreground">
            {t.summaryTightest(
              formatPeriodShort(summary.tightest.period, locale),
              formatMoney(summary.tightest.aboveBuffer, summary.tightest.currency),
            )}
          </p>
        ) : null}
      </CardContent>
    </Card>
  );
}

/**
 * "Record it": the acknowledgement a failing verdict needs and the two
 * decisions. Rendered twice, one copy per presentation: at the foot of the
 * results from `sm`, and on a phone directly under the verdict (in flow, not
 * docked), so the verdict and what to do about it share one screen. Both
 * copies drive the same state, so a resize never loses a tick.
 */
function RecordCard({
  variant,
  className,
  verdict,
  recorded,
  stale,
  acknowledged,
  onAcknowledgedChange,
  onConfirm,
  onDiscard,
  confirming,
  canConfirm,
  postPast,
  onPostPastChange,
  error,
  locale,
  t,
}: {
  variant: "desktop" | "phone";
  className?: string;
  verdict: AffordVerdict;
  recorded: AffordRecordedPlan;
  stale: boolean;
  acknowledged: boolean;
  onAcknowledgedChange: (value: boolean) => void;
  onConfirm: () => void;
  onDiscard: () => void;
  confirming: boolean;
  canConfirm: boolean;
  /** The Recurring form's choice for payments dated before today (D46): off counts them as already paid, on posts them. */
  postPast: boolean;
  onPostPastChange: (value: boolean) => void;
  error: string | null;
  locale: Locale;
  t: ReturnType<typeof getDictionary>["afford"];
}) {
  const phone = variant === "phone";
  const recurringT = getDictionary(locale).recurring;
  const checkboxId = phone ? "afford-acknowledge-phone" : "afford-acknowledge";
  const acknowledgement = (
    <div className="flex items-start gap-2.5">
      <Checkbox
        id={checkboxId}
        // On a phone the hit area grows to 44 x 44 around the 16px box. The
        // insets are measured from the 14px padding box inside its 1px
        // border. The left side stops at the card's edge (12px of padding,
        // and the card clips), so the extra width goes right, onto this
        // checkbox's own label.
        className={cn(
          "mt-0.5",
          phone && "after:-top-3.75 after:-right-4.25 after:-bottom-3.75 after:-left-3.25",
        )}
        checked={acknowledged}
        disabled={stale}
        onCheckedChange={(checked) => onAcknowledgedChange(checked === true)}
      />
      <Label htmlFor={checkboxId} className="block text-sm leading-snug font-normal">
        {verdict.outcome === "over_plan"
          ? verdict.summary && !verdict.summary.overPlan && verdict.summary.cashDip
            ? t.acknowledgeDipLabel
            : t.acknowledgeOverPlanLabel
          : t.acknowledgeLabel}
      </Label>
    </div>
  );

  return (
    <Card size="sm" className={className}>
      <CardHeader>
        <CardTitle>{t.recordHeading}</CardTitle>
        <CardDescription>
          {t.recordedNote(
            formatMoney(recorded.amount, recorded.currency),
            t.frequencyAdverb[recorded.frequency] ?? recorded.frequency,
            recorded.count,
            formatDate(recorded.firstDate, locale),
            recorded.paidCount,
          )}
          {recorded.postsNow
            ? ` ${t.postPastNote(
                recorded.postsNow.count,
                formatDate(recorded.postsNow.first, locale),
                formatDate(recorded.postsNow.last, locale),
                recorded.postsNow.capped,
              )}`
            : null}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {/* The Recurring form's switch and words (D46), shown whenever the
            plan has payments dated before today. Off, the note above says
            they count as already paid; on, it says what posting charges at
            once. Flipping it re-runs the check, since a payment it posts into
            today's pay period is judged there. */}
        {recorded.pastCount > 0 ? (
          <div className="grid gap-1.5" data-past-installments>
            <label className="flex items-center gap-2.5 text-sm max-sm:min-h-11">
              <Switch
                checked={postPast}
                disabled={confirming}
                onCheckedChange={onPostPastChange}
              />
              {recurringT.postPastLabel}
            </label>
            <p className="text-xs text-muted-foreground">{recurringT.postPastHint}</p>
          </div>
        ) : null}

        {/* Same control and sibling Checkbox + Label arrangement as the
            payday check-in's zero-buffer acknowledgement: a statement being
            made, which unlocks the button below. On a phone it arrives with
            the scroll that brings the verdict into view, so it is not also
            revealed (the reveal would change the group's height after the
            scroll has measured it, and its clipping would cut the hit
            area). */}
        {!verdict.viable ? (
          phone ? acknowledgement : <div className="reveal-block">{acknowledgement}</div>
        ) : null}

        {error ? (
          <p className="text-sm text-destructive" role="alert">
            {error}
          </p>
        ) : null}

        <div className="flex flex-wrap items-center justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onDiscard} disabled={confirming}>
            {t.addLater}
          </Button>
          <Button type="button" onClick={onConfirm} disabled={!canConfirm || confirming}>
            {t.bought}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

/**
 * The verdict's outcome in plain words (A1): fits; can pay but goes over the
 * plan by X, with where X would come from; or cannot pay, with the date and
 * the amount short. Then the two "largest payment" answers when it does not
 * fit. Every figure is the verdict's own.
 */
function VerdictExplanation({ verdict, locale }: { verdict: AffordVerdict; locale: Locale }) {
  const t = getDictionary(locale).afford;
  const summary = verdict.summary;
  if (verdict.outcome === "fits") return <p>{t.fitsSummary(verdict.periods.length)}</p>;
  const lines: string[] = [];
  if (verdict.outcome === "cannot_pay" && summary?.cannotPay) {
    const short = summary.cannotPay;
    lines.push(
      (short.when === "after" ? t.cannotPayAfterSummary : t.cannotPaySummary)(verdict.periods[0].account.name, formatDate(short.date, locale), formatMoney(short.amount, short.currency)),
    );
  }
  const dip = summary?.cashDip ?? null;
  if (dip && verdict.outcome === "over_plan" && !summary?.overPlan) {
    lines.push(t.cashDipSummary(verdict.periods[0].account.name, formatDate(dip.date, locale), formatMoney(dip.balance, dip.currency), formatMoney(dip.below, dip.currency)));
  }
  const over = summary?.overPlan ?? null;
  if (over) {
    const money = (amount: number) => (amount > 0 ? formatMoney(amount, over.currency) : null);
    lines.push(
      (verdict.outcome === "cannot_pay" ? t.overPlanAlso : t.overPlanSummary)(formatPeriodShort(over.period, locale), formatMoney(over.amount, over.currency)),
    );
    if (over.check === "account") {
      lines.push(t.overPlanAccount(verdict.periods[0].account.name));
    } else {
      const sources = t.overPlanSources(money(over.sources.budgets), money(over.sources.goals), money(over.sources.buffer), money(over.sources.beyond));
      if (sources) lines.push(sources);
    }
    if (over.carryover > 0) lines.push(t.overPlanCarryover(formatMoney(over.carryover, over.currency)));
    if (dip && verdict.outcome === "over_plan") lines.push(t.cashDipAlso(verdict.periods[0].account.name, formatDate(dip.date, locale), formatMoney(dip.below, dip.currency)));
  }
  if (summary && (summary.largestFit || summary.largestPayable)) {
    const amount = (value: { amount: number; currency: string } | null) =>
      value === null ? null : value.amount > 0 ? formatMoney(value.amount, value.currency) : t.noPaymentFits;
    lines.push(t.largestAnswers(amount(summary.largestFit), amount(summary.largestPayable), summary.account.name, summary.payments));
  }
  return (
    <>
      {lines.map((line, index) => (
        <p key={index} data-verdict-line={index}>
          {line}
        </p>
      ))}
    </>
  );
}

/**
 * "Paychecks the projection used" (A2): for each half of the month the plan
 * lands in, each account's learned income - the comparable periods read,
 * their weight, the deposits in them, which were moved back or counted at
 * the usual pay - and the sources left out because they stopped. Read from
 * each period's incomeSources; the first period of each half stands for
 * every later one of that half (they read the same history).
 */
function IncomeUsedCard({ verdict, locale }: { verdict: AffordVerdict; locale: Locale }) {
  const t = getDictionary(locale).afford;
  const seen = new Set<string>();
  const halves = verdict.periods.filter((period) => {
    if (period.confirmed || seen.has(period.period.period)) return false;
    seen.add(period.period.period);
    return true;
  });
  if (halves.length === 0) return null;
  const periodName = (key: string) => {
    const ref = parsePeriodKey(key);
    return ref ? formatPeriodShort(periodInfo(ref), locale) : key;
  };
  return (
    <Card size="sm" data-income-used>
      <CardHeader>
        <CardTitle>{t.incomeUsedHeading}</CardTitle>
        <CardDescription>{t.incomeUsedDescription}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {halves.map((period) => (
          <div key={period.key} className="space-y-2">
            {period.incomeSources.map((source) => {
              const projection = source.projection;
              if (!projection || projection.status === "none") return null;
              const half = period.period.period === "A" ? t.incomeUsedHalfA : t.incomeUsedHalfB;
              if (projection.status === "stopped") {
                return (
                  <p key={source.accountId} className="text-sm text-muted-foreground" data-income-stopped={source.accountId}>
                    {t.incomeStopped(source.name, projection.lastPaid ? periodName(projection.lastPaid) : "-")}
                  </p>
                );
              }
              return (
                <div key={source.accountId} data-income-source={source.accountId}>
                  <p className="text-sm font-medium">{t.incomeUsedFor(half, source.name, formatMoney(projection.amount, source.currency))}</p>
                  <ul className="mt-1 space-y-1 border-l-2 border-border/70 pl-3">
                    {projection.periods.map((read, readIndex) => (
                      <li key={read.key} className="text-hint text-muted-foreground" data-income-period={read.offPattern ?? undefined}>
                        <span className="text-foreground">{t.incomeUsedPeriod(periodName(read.key), read.weight)}</span>
                        {": "}
                        {read.lines.length === 0
                          ? t.incomeUsedNothing
                          : read.lines
                              .map(
                                (line) =>
                                  `${formatMoney(line.amount, source.currency)} · ${formatDate(line.date, locale)}${line.kind === "checkin" ? ` (${t.incomeUsedCheckin})` : ""}${line.movedFrom ? ` (${t.incomeUsedMoved(periodName(line.movedFrom))})` : ""}`,
                              )
                              .join("; ")}
                        {read.irregular
                          ? ` - ${
                              readIndex === projection.periods.length - 1 && readIndex > 0
                                ? t.incomeUsedOutlier(formatMoney(read.counted, source.currency), read.offPattern === "below")
                                : t.incomeUsedIrregular(formatMoney(read.counted, source.currency))
                            }`
                          : null}
                      </li>
                    ))}
                  </ul>
                </div>
              );
            })}
          </div>
        ))}
      </CardContent>
    </Card>
  );
}

export function AffordResults({
  verdict,
  recorded,
  accountName,
  stale,
  acknowledged,
  onAcknowledgedChange,
  onConfirm,
  onDiscard,
  confirming,
  postPast,
  onPostPastChange,
  error,
  locale,
  advice,
}: {
  verdict: AffordVerdict;
  recorded: AffordRecordedPlan;
  accountName: string;
  /** C2: the purchase as entered and what "Use this" does with an option; absent (or AI off) shows no advice at all. */
  advice?: { payload: unknown; onUse: (change: { firstDate?: string; installments?: number; accountId?: string }) => void; aiEnabled: boolean };
  /** The inputs changed since this verdict was computed - shown, but nothing can be recorded from it. */
  stale: boolean;
  acknowledged: boolean;
  onAcknowledgedChange: (value: boolean) => void;
  onConfirm: () => void;
  onDiscard: () => void;
  confirming: boolean;
  postPast: boolean;
  onPostPastChange: (value: boolean) => void;
  error: string | null;
  locale: Locale;
}) {
  const t = getDictionary(locale).afford;
  const canConfirm = !stale && (verdict.viable || acknowledged);
  const periodsWithoutHistory = verdict.periods.filter((period) => period.account.basis === "none");
  // Periods with no confirmed check-in whose commitments carry an estimate of
  // what they will put toward goals - marked in both tables and spelled out
  // under the projection, goal by goal, so the estimate is never mistaken for
  // a confirmed figure.
  const periodsWithEstimate = verdict.periods.filter((period) => period.estimatedGoals.length > 0);
  // How many comparable periods each period's income averages. Usually one
  // count for the whole purchase, said once in the description; when periods
  // draw on different history (a confirmed check-in joins one half of the
  // month only) each row says its own.
  // A confirmed period's income is the paycheck it recorded, not an average,
  // so it has no count of its own to state.
  // With every period confirmed, the count only says how later periods are projected.
  const projected = verdict.periods.some((period) => !period.confirmed)
    ? verdict.periods.filter((period) => !period.confirmed)
    : verdict.periods;
  const incomePeriodCounts = [...new Set(projected.map((period) => period.flexible.incomePeriods))];
  // Whether the payday check-ins behind these periods are confirmed: the
  // projection note only says none exists when none does.
  const coverage = checkInCoverage(verdict.periods);
  const sharedIncomePeriods = incomePeriodCounts.length === 1 ? incomePeriodCounts[0] : null;
  const fewestIncomePeriods = Math.min(...incomePeriodCounts.filter((count) => count > 0));
  const lowIncomeHistory = Number.isFinite(fewestIncomePeriods) && fewestIncomePeriods < MIN_INCOME_HISTORY_PERIODS;
  // How far back an account with no income at all was checked.
  const periodsCheckedWithoutHistory = Math.max(0, ...periodsWithoutHistory.map((period) => period.historyPeriods));
  // The essential fixed column and line appear once any period assumes an
  // amount; among them, a period with nothing to go on shows a dash, not 0.
  const showEssential = showsEssentialFixed(verdict.periods);
  const accountCurrency = verdict.periods[0]?.account.currency ?? recorded.currency;
  const displayCurrency = verdict.periods[0]?.flexible.currency ?? recorded.currency;
  const recordProps = {
    verdict,
    recorded,
    stale,
    acknowledged,
    onAcknowledgedChange,
    onConfirm,
    onDiscard,
    confirming,
    canConfirm,
    postPast,
    onPostPastChange,
    error,
    locale,
    t,
  };

  // On a phone the verdict lands below a long form, so each new one (a new
  // object per evaluation) is brought into view with its decision.
  // "nearest" moves the least: the group's foot just clears the tab bar, or,
  // if it is taller than the screen, its head sits under the header.
  const verdictRef = useRef<HTMLDivElement>(null);
  // Everything behind the breakdowns - the summary, the per-payment table,
  // the shortfalls and the projection - folded under "Show the math".
  const [mathOpen, setMathOpen] = useState(false);
  useEffect(() => {
    if (!window.matchMedia("(width < 40rem)").matches) return;
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    verdictRef.current?.scrollIntoView({ block: "nearest", behavior: reduceMotion ? "auto" : "smooth" });
  }, [verdict]);

  // Every payment posted into a pay period that has ended (pastInstallments
  // "post"): no period is left to judge, so there is no verdict, table or
  // projection to show - only the plan and what recording it posts.
  if (verdict.periods.length === 0) {
    return (
      <div className="space-y-5">
        <div
          ref={verdictRef}
          className="max-sm:scroll-mt-[calc(3.5rem+1px+1rem)] max-sm:scroll-mb-[calc(50px+env(safe-area-inset-bottom)+1rem)]"
        >
          <Alert aria-live="polite">
            <AlertDescription>
              <p>{t.nothingAheadToCheck}</p>
              {stale ? <p className="text-[var(--warning)]">{t.resultsStale}</p> : null}
            </AlertDescription>
          </Alert>
          <RecordCard {...recordProps} variant="phone" className="mt-5 sm:hidden" />
        </div>
        <RecordCard {...recordProps} variant="desktop" className="max-sm:hidden" />
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* The verdict and, on a phone, the decision it asks for: one group,
          scrolled into view together when a verdict arrives. The scroll
          margins keep it clear of the sticky chrome with a 1rem gap: the
          header is h-14 plus its 1px border-b, the tab bar 49px of tabs plus
          its 1px border-t plus the home-indicator inset. */}
      <div
        ref={verdictRef}
        className="max-sm:scroll-mt-[calc(3.5rem+1px+1rem)] max-sm:scroll-mb-[calc(50px+env(safe-area-inset-bottom)+1rem)]"
      >
        <Alert
          aria-live="polite"
          data-outcome={verdict.outcome}
          className={cn(
            verdict.outcome === "fits"
              ? "border-[var(--good)]/40"
              : verdict.outcome === "over_plan"
                ? "border-[var(--warning)]/40"
                : "border-[var(--critical)]/40",
          )}
        >
          <AlertTitle className="flex items-center gap-2">
            <span
              className={cn(
                verdict.outcome === "fits" ? "figure text-base" : "text-base font-medium",
                verdict.outcome === "fits"
                  ? "text-[var(--good)]"
                  : verdict.outcome === "over_plan"
                    ? "text-[var(--warning)]"
                    : "text-[var(--critical)]",
              )}
            >
              {verdict.outcome === "fits"
                ? t.verdictFits
                : verdict.outcome === "over_plan"
                  ? verdict.summary && !verdict.summary.overPlan && verdict.summary.cashDip
                    ? t.verdictDipsBuffer
                    : t.verdictOverPlan
                  : t.verdictCannotPay}
            </span>
          </AlertTitle>
          <AlertDescription>
            <VerdictExplanation verdict={verdict} locale={locale} />
            {stale ? <p className="text-[var(--warning)]">{t.resultsStale}</p> : null}
            {/* C2's note, asked by itself once the verdict is in (fix 4). */}
            {advice?.aiEnabled && !stale ? (
              <AffordAdvice payload={advice.payload} verdictToken={verdict} onUse={advice.onUse} locale={locale} />
            ) : null}
          </AlertDescription>
        </Alert>

        {/* The verdict's math at a glance: one short sum per pay period the
            plan lands in, for the check that decides it, the other check as a
            line under it (src/lib/afford-breakdown.ts). */}
        <Card size="sm" className="mt-5">
          <CardContent>
            <div className="divide-y divide-border/70">
              {verdict.periods.map((period) => (
                <PeriodBreakdownView
                  key={period.key}
                  breakdown={period.breakdown}
                  locale={locale}
                  className="py-4 first:pt-0 last:pb-0"
                />
              ))}
            </div>
          </CardContent>
        </Card>


        <RecordCard {...recordProps} variant="phone" className="mt-5 sm:hidden" />
      </div>

      <div>
        <Button
          type="button"
          variant="outline"
          className="max-sm:min-h-11 max-sm:w-full"
          aria-expanded={mathOpen}
          aria-controls="afford-math"
          onClick={() => setMathOpen((open) => !open)}
        >
          {mathOpen ? t.hideMath : t.showMath}
          <ChevronDown aria-hidden className={cn("transition-transform", mathOpen && "rotate-180")} />
        </Button>
      </div>

      {mathOpen ? (
      <div id="afford-math" className="space-y-5">
      {verdict.summary ? (
        <AffordSummaryCard summary={verdict.summary} viable={verdict.viable} locale={locale} />
      ) : null}

      <IncomeUsedCard verdict={verdict} locale={locale} />

      <Card>
        <CardContent>
          <div className="hidden sm:block">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t.columnPayment}</TableHead>
                  <TableHead>{t.columnDate}</TableHead>
                  <TableHead>{t.columnPeriod}</TableHead>
                  <TableHead className="text-right">{t.columnAmount}</TableHead>
                  {/* These two headings are sentences; letting them wrap keeps
                      the verdict column on screen at desktop widths instead of
                      pushing it into the horizontal scroll. */}
                  <TableHead className="min-w-40 text-right whitespace-normal">
                    {t.columnAccountCheck(accountName)}
                    <span className="block text-badge font-normal text-muted-foreground">
                      {t.columnBeforeAfter} · {accountCurrency}
                    </span>
                  </TableHead>
                  <TableHead className="min-w-40 text-right whitespace-normal">
                    {t.columnFlexibleCheck}
                    <span className="block text-badge font-normal text-muted-foreground">
                      {t.columnBeforeAfter} · {displayCurrency}
                    </span>
                  </TableHead>
                  <TableHead>{t.columnVerdict}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {verdict.periods.map((period) => (
                  <Fragment key={period.key}>
                    {period.installments.map((installment, index) => (
                      <TableRow key={installment.index}>
                        <TableCell className="text-muted-foreground">
                          {t.paymentLabel(installment.index)}
                        </TableCell>
                        <TableCell>{formatDate(installment.date, locale)}</TableCell>
                        <TableCell>
                          {formatPeriodShort(period.period, locale)}
                          {index === 0 && period.installments.length > 1 ? (
                            <span className="block text-badge text-muted-foreground">
                              {t.checkedTogether(period.installments.length)}
                            </span>
                          ) : null}
                          {index === 0 && period.estimatedGoals.length > 0 ? (
                            <span className="block text-badge text-muted-foreground">
                              {t.estimatedInCommitments}
                            </span>
                          ) : null}
                        </TableCell>
                        <TableCell className="text-right">
                          <span className="figure">{formatMoney(installment.amount, verdict.currency)}</span>
                        </TableCell>
                        {/* The checks are per period, so a period owed several
                            installments shows them once, spanning its rows. */}
                        {index === 0 ? (
                          <>
                            <TableCell rowSpan={period.installments.length} className="text-right align-middle">
                              <BeforeAfter
                                before={period.account.headroomBefore}
                                after={period.account.headroomAfter}
                                currency={period.account.currency}
                                passes={period.account.passes}
                              />
                            </TableCell>
                            <TableCell rowSpan={period.installments.length} className="text-right align-middle">
                              <BeforeAfter
                                before={period.flexible.availableBefore}
                                after={period.flexible.availableAfter}
                                currency={period.flexible.currency}
                                passes={period.flexible.passes}
                              />
                            </TableCell>
                            <TableCell rowSpan={period.installments.length} className="align-middle">
                              <VerdictBadge passes={period.passes} t={t} />
                            </TableCell>
                          </>
                        ) : null}
                      </TableRow>
                    ))}
                  </Fragment>
                ))}
              </TableBody>
            </Table>
          </div>

          {/* On a phone (below `sm`) one card per pay period: the period and
              its verdict, the installments it owes, then the two checks as
              labelled before/after lines. */}
          <ul className="divide-y sm:hidden">
            {verdict.periods.map((period) => (
              <li key={period.key} className="space-y-3 py-4 first:pt-0 last:pb-0">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-sm font-medium">{formatPeriodShort(period.period, locale)}</p>
                    {period.installments.length > 1 ? (
                      <p className="text-badge text-muted-foreground">
                        {t.checkedTogether(period.installments.length)}
                      </p>
                    ) : null}
                    {period.estimatedGoals.length > 0 ? (
                      <p className="text-badge text-muted-foreground">{t.estimatedInCommitments}</p>
                    ) : null}
                  </div>
                  <VerdictBadge passes={period.passes} t={t} />
                </div>
                <ul className="space-y-1">
                  {period.installments.map((installment) => (
                    <li key={installment.index} className="flex items-baseline justify-between gap-3 text-sm">
                      <span className="min-w-0">
                        <span className="text-muted-foreground">{t.paymentLabel(installment.index)}</span>
                        {" · "}
                        {formatDate(installment.date, locale)}
                      </span>
                      <span className="figure">{formatMoney(installment.amount, verdict.currency)}</span>
                    </li>
                  ))}
                </ul>
                <dl className="space-y-2">
                  <div className="flex items-start justify-between gap-3">
                    <dt className="min-w-0 text-sm">
                      {t.columnAccountCheck(accountName)}
                      <span className="block text-badge text-muted-foreground">
                        {t.columnBeforeAfter} · {period.account.currency}
                      </span>
                    </dt>
                    <dd>
                      <BeforeAfter
                        before={period.account.headroomBefore}
                        after={period.account.headroomAfter}
                        currency={period.account.currency}
                        passes={period.account.passes}
                      />
                    </dd>
                  </div>
                  <div className="flex items-start justify-between gap-3">
                    <dt className="min-w-0 text-sm">
                      {t.columnFlexibleCheck}
                      <span className="block text-badge text-muted-foreground">
                        {t.columnBeforeAfter} · {period.flexible.currency}
                      </span>
                    </dt>
                    <dd>
                      <BeforeAfter
                        before={period.flexible.availableBefore}
                        after={period.flexible.availableAfter}
                        currency={period.flexible.currency}
                        passes={period.flexible.passes}
                      />
                    </dd>
                  </div>
                </dl>
              </li>
            ))}
          </ul>
        </CardContent>
      </Card>

      {verdict.failing.length > 0 ? (
        <Card size="sm">
          <CardHeader>
            <CardTitle>{t.shortfallHeading}</CardTitle>
          </CardHeader>
          <CardContent>
            <ul className="list-disc space-y-1 pl-4 text-sm">
              {verdict.failing.flatMap((period: PeriodVerdict) => {
                const lines: { key: string; text: string }[] = [];
                if (period.cash && !period.cash.passes) {
                  lines.push({
                    key: `${period.key}-cash`,
                    text: (period.cash.left < 0 ? t.shortfallCash : t.shortfallCashAfter)(
                      formatPeriodShort(period.period, locale),
                      period.account.name,
                      formatDate(period.cash.shortDate, locale),
                      formatMoney(period.cash.shortfall, period.account.currency),
                    ),
                  });
                }
                if (period.cash && period.cash.status === "dip") {
                  lines.push({
                    key: `${period.key}-dip`,
                    text: t.shortfallDip(
                      formatPeriodShort(period.period, locale),
                      period.account.name,
                      formatDate(period.cash.window.lowest.date, locale),
                      formatMoney(period.cash.belowBuffer, period.account.currency),
                    ),
                  });
                }
                if (period.overPlan) {
                  lines.push({
                    key: `${period.key}-plan`,
                    text: t.shortfallOverPlan(formatPeriodShort(period.period, locale), formatMoney(period.overPlan.amount, period.overPlan.currency)),
                  });
                }
                if (period.cash) return lines;
                if (!period.account.passes) {
                  lines.push({
                    key: `${period.key}-account`,
                    text: t.accountShortfall(
                      formatPeriodShort(period.period, locale),
                      period.account.name,
                      formatMoney(period.account.shortfall, period.account.currency),
                    ),
                  });
                }
                if (!period.flexible.passes) {
                  lines.push({
                    key: `${period.key}-flexible`,
                    text: t.flexibleShortfall(
                      formatPeriodShort(period.period, locale),
                      formatMoney(period.flexible.shortfall, period.flexible.currency),
                    ),
                  });
                }
                return lines;
              }).map((line) => (
                <li key={line.key}>{line.text}</li>
              ))}
            </ul>
          </CardContent>
        </Card>
      ) : null}

      {/* The last card on a phone: the desktop Record card after it is only
          hidden there, so space-y would still give this one its gap. */}
      <Card size="sm" className="max-sm:mb-0">
        <CardHeader>
          <CardTitle>{t.projectionHeading}</CardTitle>
          <CardDescription>
            {t.projectionDescription(
              accountName,
              sharedIncomePeriods,
              coverage,
              verdict.periods.filter((period) => period.confirmed).map((period) => formatPeriodShort(period.period, locale)),
            )}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <ScrollFade>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t.columnPeriod}</TableHead>
                  <TableHead colSpan={showEssential ? 4 : 3} className="text-right">
                    {t.projectionAccountColumns(accountName)} · {accountCurrency}
                  </TableHead>
                  <TableHead colSpan={showEssential ? 4 : 3} className="text-right">
                    {t.projectionPeriodColumns} · {displayCurrency}
                  </TableHead>
                </TableRow>
                <TableRow>
                  <TableHead />
                  <TableHead className="text-right text-badge font-normal text-muted-foreground">
                    {t.projectionIncome}
                  </TableHead>
                  <TableHead className="text-right text-badge font-normal text-muted-foreground">
                    {t.projectionCommitted}
                  </TableHead>
                  {showEssential ? (
                    <TableHead className="text-right text-badge font-normal text-muted-foreground">
                      {t.projectionEssential}
                    </TableHead>
                  ) : null}
                  <TableHead className="text-right text-badge font-normal text-muted-foreground">
                    {t.projectionBuffer}
                  </TableHead>
                  <TableHead className="text-right text-badge font-normal text-muted-foreground">
                    {t.projectionIncome}
                  </TableHead>
                  <TableHead className="text-right text-badge font-normal text-muted-foreground">
                    {t.projectionCommitted}
                  </TableHead>
                  {showEssential ? (
                    <TableHead className="text-right text-badge font-normal text-muted-foreground">
                      {t.projectionEssential}
                    </TableHead>
                  ) : null}
                  <TableHead className="text-right text-badge font-normal text-muted-foreground">
                    {t.projectionBuffer}
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {verdict.periods.map((period) => (
                  <TableRow key={period.key}>
                    <TableCell>
                      {formatPeriodShort(period.period, locale)}
                      {period.confirmed ? (
                        <span className="block text-badge text-muted-foreground">{t.projectionConfirmed}</span>
                      ) : sharedIncomePeriods === null ? (
                        <span className="block text-badge text-muted-foreground">
                          {t.projectionIncomePeriods(period.flexible.incomePeriods)}
                        </span>
                      ) : null}
                    </TableCell>
                    <TableCell className="figure text-right">
                      {formatMoney(period.account.income, period.account.currency)}
                    </TableCell>
                    <TableCell className="figure text-right">
                      {formatMoney(period.account.committed, period.account.currency)}
                      {period.estimatedGoals.length > 0 ? <span className="text-muted-foreground"> *</span> : null}
                    </TableCell>
                    {showEssential ? (
                      <TableCell className="figure text-right">
                        {period.essentialFixedBasis === "none"
                          ? "-"
                          : formatMoney(period.account.essentialFixed, period.account.currency)}
                      </TableCell>
                    ) : null}
                    <TableCell className="figure text-right">
                      {formatMoney(period.account.buffer, period.account.currency)}
                    </TableCell>
                    <TableCell className="figure text-right">
                      {formatMoney(period.flexible.income, period.flexible.currency)}
                    </TableCell>
                    <TableCell className="figure text-right">
                      {formatMoney(period.flexible.committed, period.flexible.currency)}
                      {period.estimatedGoals.length > 0 ? <span className="text-muted-foreground"> *</span> : null}
                    </TableCell>
                    {showEssential ? (
                      <TableCell className="figure text-right">
                        {period.essentialFixedBasis === "none"
                          ? "-"
                          : formatMoney(period.flexible.essentialFixed, period.flexible.currency)}
                      </TableCell>
                    ) : null}
                    <TableCell className="figure text-right">
                      {formatMoney(period.flexible.buffer, period.flexible.currency)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </ScrollFade>
          {periodsWithEstimate.length > 0 ? (
            <ul className="space-y-1 text-xs text-muted-foreground">
              {periodsWithEstimate.map((period) => (
                <li key={period.key}>
                  {t.estimatedGoalFunding(
                    formatPeriodShort(period.period, locale),
                    period.estimatedGoals.map((goal) =>
                      t.estimatedGoalItem(formatMoney(goal.amount, period.flexible.currency), goal.name),
                    ),
                  )}
                </li>
              ))}
            </ul>
          ) : null}
          {/* A confirmed period's room also counts its carryover and cap (K4),
              which have no column: said here so the figures add up. */}
          {verdict.periods.flatMap((period) => [
            ...(period.flexible.carryover > 0
              ? [
                  <p key={`${period.key}:carryover`} className="text-xs text-muted-foreground">
                    {t.confirmedCarryoverLine(formatPeriodShort(period.period, locale), formatMoney(period.flexible.carryover, period.flexible.currency))}
                  </p>,
                ]
              : []),
            ...(period.flexible.cap > 0
              ? [
                  <p key={`${period.key}:cap`} className="text-xs text-muted-foreground">
                    {t.confirmedCapLine(formatPeriodShort(period.period, locale), formatMoney(period.flexible.cap, period.flexible.currency))}
                  </p>,
                ]
              : []),
          ])}
          {showEssential ? (
            <p className="text-xs text-muted-foreground">
              {t.essentialFixedLine(
                verdict.periods.map((period) =>
                  t.essentialFixedPeriod(
                    formatPeriodShort(period.period, locale),
                    formatMoney(period.flexible.essentialFixed, period.flexible.currency),
                    period.essentialFixedBasis === "unset" ? "none" : period.essentialFixedBasis,
                  ),
                ),
              )}
            </p>
          ) : (
            <p className="text-xs text-muted-foreground">{t.noEssentialFixed}</p>
          )}
          {lowIncomeHistory ? (
            <p className="text-xs text-[var(--warning)]">{t.lowIncomeHistory(fewestIncomePeriods)}</p>
          ) : null}
          {periodsWithoutHistory.length > 0 ? (
            <p className="text-xs text-[var(--warning)]">
              {t.noHistoryForAccount(accountName, periodsCheckedWithoutHistory)}
            </p>
          ) : null}
        </CardContent>
      </Card>
      </div>
      ) : null}

      <RecordCard {...recordProps} variant="desktop" className="max-sm:hidden" />
    </div>
  );
}
