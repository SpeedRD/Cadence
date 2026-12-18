"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import { toast } from "sonner";

import { AffordResults } from "@/components/afford/afford-results";
import { Field } from "@/components/form/field";
import { AccountSelect, CurrencySelect, EnumSelect, type Option } from "@/components/form/selects";
import { PaydayAmountInput } from "@/components/payday/amount-input";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import {
  MAX_INSTALLMENTS,
  buildInstallments,
  equalInstallmentAmount,
  installmentDates,
  isPaidInstallment,
  type AffordVerdict,
} from "@/lib/afford";
import { formatMoney } from "@/lib/currency";
import { fromISODate } from "@/lib/date";
import { formatDate, formatPeriodShort } from "@/lib/date-format";
import { getDictionary, type Locale } from "@/lib/i18n";
import { AFFORD_FREQUENCIES } from "@/lib/labels";
import { round2 } from "@/lib/money";
import { periodForDate } from "@/lib/period";
import { confirmAffordAction, evaluateAffordAction } from "@/server/actions/afford";
import { cn } from "@/lib/utils";

import type { AffordRecordedPlan } from "@/lib/data/afford";

interface Evaluated {
  /** The inputs this verdict was computed from, so an edit since is detected. */
  signature: string;
  verdict: AffordVerdict;
  recorded: AffordRecordedPlan;
}

function parseCount(text: string): number {
  const value = Number.parseInt(text, 10);
  if (!Number.isFinite(value)) return 0;
  return Math.min(MAX_INSTALLMENTS, Math.max(0, value));
}

export function AffordCalculator({
  accounts,
  defaultCurrency,
  today,
  locale,
  aiEnabled = false,
}: {
  accounts: Option[];
  defaultCurrency: string;
  /** C2: whether "Get advice" is offered under a verdict. */
  aiEnabled?: boolean;
  /** "YYYY-MM-DD" in the app's timezone - the default first payment date. */
  today: string;
  locale: Locale;
}) {
  const t = getDictionary(locale).afford;
  const common = getDictionary(locale).common;
  const recurringT = getDictionary(locale).recurring;

  const [name, setName] = useState("");
  const [total, setTotal] = useState(0);
  const [currency, setCurrency] = useState(defaultCurrency);
  const [countText, setCountText] = useState("3");
  const [frequency, setFrequency] = useState("MONTHLY");
  const [firstDate, setFirstDate] = useState(today);
  const [accountId, setAccountId] = useState(accounts[0]?.id ?? "");
  const [evaluated, setEvaluated] = useState<Evaluated | null>(null);
  const [acknowledged, setAcknowledged] = useState(false);
  // D46, the Recurring form's choice: payments dated before today count as
  // already paid unless the user says they are not in the accounts.
  const [postPast, setPostPast] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [recordedName, setRecordedName] = useState<string | null>(null);
  const [evaluating, startEvaluating] = useTransition();
  const [confirming, startConfirming] = useTransition();

  const count = parseCount(countText);
  // The same function the server runs on the same two inputs, so the rows
  // shown here are the amount that gets checked and, on confirm, recorded.
  const amount = equalInstallmentAmount(total, count);
  const firstDateParsed = fromISODate(firstDate);
  const dates = firstDateParsed
    ? installmentDates(firstDateParsed, frequency as (typeof AFFORD_FREQUENCIES)[number], count)
    : [];
  const installments = amount > 0 ? buildInstallments(dates, amount) : [];
  // Payments dated before today were made already: marked here, set aside from
  // every check and left out of what "I bought this" records (see
  // evaluateAffordRequest), by the same test the server applies.
  const todayDate = fromISODate(today);
  const isPaid = (date: Date) => todayDate !== null && isPaidInstallment(date, todayDate);
  const hasPaidRows = installments.some((installment) => isPaid(installment.date));
  const allPaidRows = installments.length > 0 && installments.every((installment) => isPaid(installment.date));
  // The switch only means something while the plan has a payment before
  // today; with none it is not shown and not sent.
  const postsPast = postPast && hasPaidRows;
  // A row the verdict cards do not list: a past payment, unless it is posted
  // into today's pay period, where the verdict judges it (evaluateAffordRequest).
  const todayPeriodKey = todayDate ? periodForDate(todayDate).key : null;
  const isUnjudged = (date: Date) => isPaid(date) && !(postsPast && periodForDate(date).key === todayPeriodKey);
  const hasUnjudgedRows = installments.some((installment) => isUnjudged(installment.date));
  const installmentsTotal = round2(amount * count);
  const roundingDifference = round2(installmentsTotal - total);
  const account = accounts.find((option) => option.id === accountId) ?? null;

  const payload = {
    name: name.trim(),
    currency,
    frequency,
    firstDate,
    accountId,
    totalAmount: total,
    installments: count,
    pastInstallments: postsPast ? ("post" as const) : ("paid" as const),
  };
  const signature = JSON.stringify(payload);
  const stale = evaluated !== null && evaluated.signature !== signature;
  // On a phone the per-period verdict cards list every installment - number,
  // date, period and amount - so once a verdict for exactly these inputs
  // exists the schedule card keeps only its total. A stale verdict lists the
  // old schedule, so an edit brings the full one back.
  const scheduleCollapsed = evaluated !== null && !stale;

  function resetAll() {
    setName("");
    setTotal(0);
    setCurrency(defaultCurrency);
    setCountText("3");
    setFrequency("MONTHLY");
    setFirstDate(today);
    setEvaluated(null);
    setAcknowledged(false);
    setPostPast(false);
    setError(null);
  }

  function evaluate(request: typeof payload = payload) {
    const requestSignature = JSON.stringify(request);
    setError(null);
    setRecordedName(null);
    setAcknowledged(false);
    startEvaluating(async () => {
      const result = await evaluateAffordAction({ ...request, acknowledged: false });
      if (!result.ok) {
        setEvaluated(null);
        setError(result.error);
        return;
      }
      setEvaluated({ signature: requestSignature, verdict: result.verdict, recorded: result.recorded });
    });
  }

  // Flipping the switch re-runs the check: a payment it posts into today's
  // pay period is judged there, and what "I bought this" records changes.
  function choosePostPast(value: boolean) {
    setPostPast(value);
    evaluate({ ...payload, pastInstallments: value && hasPaidRows ? "post" : "paid" });
  }

  function confirm() {
    if (!evaluated || stale) return;
    setError(null);
    startConfirming(async () => {
      const result = await confirmAffordAction({ ...payload, acknowledged });
      if (!result.ok) {
        setError(result.error);
        return;
      }
      toast.success(result.message);
      const boughtName = payload.name;
      resetAll();
      setRecordedName(boughtName);
    });
  }

  const canEvaluate =
    payload.name.length > 0 && count > 0 && firstDateParsed !== null && accountId !== "" && amount > 0;

  return (
    <div className="space-y-5">
      {recordedName ? (
        <Alert className="border-[var(--good)]/40">
          <AlertTitle>{t.recordedTitle(recordedName)}</AlertTitle>
          <AlertDescription>
            <p>{t.recordedDescription}</p>
            <Link href="/recurring" className="underline underline-offset-3 hover:text-foreground">
              {t.viewRecurring}
            </Link>
          </AlertDescription>
        </Alert>
      ) : null}

      <div className="grid gap-5 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
        <Card>
          <CardHeader>
            <CardTitle>{t.purchaseHeading}</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-4">
            <Field label={t.purchaseName} htmlFor="afford-name">
              <Input
                id="afford-name"
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder={t.purchaseNamePlaceholder}
                maxLength={80}
              />
            </Field>

            <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_110px]">
              <Field label={t.totalAmount} htmlFor="afford-total">
                <PaydayAmountInput
                  id="afford-total"
                  value={total}
                  onChange={(value) => setTotal(Math.max(0, value))}
                />
              </Field>
              <Field label={common.currency} htmlFor="afford-currency">
                <CurrencySelect
                  id="afford-currency"
                  name="currency"
                  value={currency}
                  onValueChange={setCurrency}
                />
              </Field>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <Field label={t.installments} htmlFor="afford-count" hint={t.installmentsHint}>
                <Input
                  id="afford-count"
                  inputMode="numeric"
                  className="font-mono"
                  value={countText}
                  onChange={(event) => {
                    const raw = event.target.value;
                    if (raw !== "" && !/^\d{1,3}$/.test(raw)) return;
                    setCountText(raw);
                  }}
                />
              </Field>
              <Field label={t.frequency} htmlFor="afford-frequency">
                <EnumSelect
                  id="afford-frequency"
                  name="frequency"
                  options={AFFORD_FREQUENCIES}
                  labels={common.frequencyLabels}
                  value={frequency}
                  onValueChange={setFrequency}
                />
              </Field>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <Field label={t.firstPayment} htmlFor="afford-first" hint={t.firstPaymentHint}>
                <Input
                  id="afford-first"
                  type="date"
                  value={firstDate}
                  onChange={(event) => setFirstDate(event.target.value)}
                />
              </Field>
              <Field label={t.account} htmlFor="afford-account" hint={t.accountHint}>
                <AccountSelect
                  id="afford-account"
                  name="accountId"
                  accounts={accounts}
                  defaultValue={accountId || undefined}
                  common={common}
                  onValueChange={setAccountId}
                />
              </Field>
            </div>
          </CardContent>
        </Card>

        <Card>
          {/* Collapsed, the header's gap-0 also drops the 4px row CardHeader
              keeps for a description it only hides. */}
          <CardHeader className={cn(scheduleCollapsed && "max-sm:gap-0")}>
            <CardTitle>{t.scheduleHeading}</CardTitle>
            <CardDescription className={cn(scheduleCollapsed && "max-sm:hidden")}>
              {t.scheduleDescription}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {installments.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t.noScheduleYet}</p>
            ) : (
              <ul className={cn("divide-y divide-border/70", scheduleCollapsed && !hasUnjudgedRows && "max-sm:hidden")}>
                {installments.map((installment) => {
                  const period = periodForDate(installment.date);
                  const past = isPaid(installment.date);
                  const paid = past && !postsPast;
                  return (
                    <li
                      key={installment.index}
                      className={cn(
                        "flex flex-wrap items-center justify-between gap-2 py-2 first:pt-0 last:pb-0",
                        // The verdict cards list every payment they judge, so a
                        // phone with a verdict keeps only the others here.
                        scheduleCollapsed && !isUnjudged(installment.date) && "max-sm:hidden",
                      )}
                    >
                      <div className="min-w-0">
                        <p className="text-sm">{t.paymentLabel(installment.index)}</p>
                        <p className="text-hint text-muted-foreground">
                          {formatDate(installment.date, locale)} · {formatPeriodShort(period, locale)}
                          {paid ? ` · ${t.alreadyPaid}` : past ? ` · ${t.postsWhenRecorded}` : ""}
                        </p>
                      </div>
                      <span className={cn("figure text-sm", paid && "text-muted-foreground")}>
                        {formatMoney(installment.amount, currency)}
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}

            {installments.length > 0 ? (
              <div
                className={cn(
                  "flex flex-wrap items-baseline justify-between gap-2 border-t border-border/70 pt-3 text-sm",
                  scheduleCollapsed && "max-sm:border-t-0 max-sm:pt-0",
                )}
              >
                <span className="text-muted-foreground">{t.scheduleTotal}</span>
                <span className="text-right">
                  <span className="figure">{formatMoney(installmentsTotal, currency)}</span>
                  {roundingDifference !== 0 ? (
                    <span className="block text-hint text-muted-foreground">
                      {roundingDifference < 0
                        ? t.scheduleRoundedUnder(formatMoney(-roundingDifference, currency))
                        : t.scheduleRoundedOver(formatMoney(roundingDifference, currency))}
                    </span>
                  ) : null}
                </span>
              </div>
            ) : null}

            <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
              <Button type="button" onClick={() => evaluate()} disabled={!canEvaluate || evaluating}>
                {evaluating ? t.checking : t.checkAffordability}
              </Button>
            </div>
            {error && !evaluated ? (
              <p className="text-sm text-destructive" role="alert">
                {error}
              </p>
            ) : null}
            {/* Every payment is before today: with the switch off there is no
                verdict to record from, so the refusal above carries the
                switch the Record card otherwise holds. */}
            {!evaluated && allPaidRows && (error !== null || postsPast) ? (
              <div className="grid gap-1.5" data-past-installments>
                <label className="flex items-center gap-2.5 text-sm max-sm:min-h-11">
                  <Switch
                    checked={postsPast}
                    disabled={evaluating || !canEvaluate}
                    onCheckedChange={choosePostPast}
                  />
                  {recurringT.postPastLabel}
                </label>
                <p className="text-xs text-muted-foreground">{recurringT.postPastHint}</p>
              </div>
            ) : null}
          </CardContent>
        </Card>
      </div>

      {evaluated && account ? (
        <div className={cn(stale && "opacity-70")}>
          <AffordResults
            verdict={evaluated.verdict}
            recorded={evaluated.recorded}
            accountName={account.name}
            stale={stale}
            acknowledged={acknowledged}
            onAcknowledgedChange={setAcknowledged}
            onConfirm={confirm}
            onDiscard={resetAll}
            confirming={confirming}
            postPast={postsPast}
            onPostPastChange={choosePostPast}
            error={error}
            advice={{
              payload: { ...payload, acknowledged: false },
              aiEnabled,
              onUse: (change) => {
                const next = {
                  ...payload,
                  ...(change.firstDate ? { firstDate: change.firstDate } : {}),
                  ...(change.installments ? { installments: change.installments } : {}),
                  ...(change.accountId ? { accountId: change.accountId } : {}),
                };
                if (change.firstDate) setFirstDate(change.firstDate);
                if (change.installments) setCountText(String(change.installments));
                if (change.accountId) setAccountId(change.accountId);
                evaluate(next);
              },
            }}
            locale={locale}
          />
        </div>
      ) : null}
    </div>
  );
}
