"use client";

import { useActionState, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";

import { SubmitButton } from "@/components/form/submit-button";
import { StepBalances } from "@/components/payday/step-balances";
import { StepCommitments } from "@/components/payday/step-commitments";
import { StepConfirm } from "@/components/payday/step-confirm";
import { StepFlexible } from "@/components/payday/step-flexible";
import { StepIncome } from "@/components/payday/step-income";
import { PeriodRail } from "@/components/period-rail";
import { TransferDialog } from "@/components/transactions/transfer-dialog";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { convert, formatMoney, type RateTable } from "@/lib/currency";
import { toISODate } from "@/lib/date";
import { formatPeriodLong } from "@/lib/date-format";
import type { PaydayCheckinDraft } from "@/lib/data/payday";
import { getDictionary, type Locale } from "@/lib/i18n";
import { round2 } from "@/lib/money";
import { ledgerDepositsIssue, oneOffIncomeIssue } from "@/lib/period-income";
import {
  draftAccountBuffers,
  draftFlexibleRoom,
  planGoalFunding,
  reachedGoalFunding,
  resolveFlexibleCategories,
  resolveGoalFunding,
  suggestCoverShortfall,
  type CoverShortfallSuggestion,
} from "@/lib/payday";
import { skipReasonLabel } from "@/lib/labels";
import { cn } from "@/lib/utils";
import { confirmPaydayCheckinAction, type PaydayActionState } from "@/server/actions/payday";

import type { PaydayAcknowledgementState } from "@/lib/data/payday";
import { reassignRecurringAccountAction } from "@/server/actions/recurring";

const STEP_COUNT = 5;

export function PaydayCheckinDialog({
  draft,
  rates,
  locale,
  open,
  onOpenChange,
}: {
  draft: PaydayCheckinDraft;
  rates: RateTable;
  locale: Locale;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const t = getDictionary(locale).payday;
  const common = getDictionary(locale).common;
  const [step, setStep] = useState(1);
  // Which way the last step change went, so the incoming step enters from the
  // side the user came from. Set alongside setStep in the same event, so the
  // render that draws the new step already knows its direction.
  const [stepDir, setStepDir] = useState(1);
  const goToStep = (next: number) => {
    setStepDir(next > step ? 1 : -1);
    setStep(next);
  };
  const [plan, setPlan] = useState<PaydayCheckinDraft>(draft);
  const [acknowledgedDeficit, setAcknowledgedDeficit] = useState(false);
  const [acknowledgedZeroBuffer, setAcknowledgedZeroBuffer] = useState(false);
  const [reassigningItemId, setReassigningItemId] = useState<string | null>(null);
  // The confirmation toast is raised here, where the server's answer arrives,
  // not from `state` in an effect: confirming moves the Dashboard's check-in
  // card to another place in the page (it stops leading), which remounts this
  // dialog with a fresh `state`, so an effect would never see the answer.
  const confirmAndAnnounce = async (previous: PaydayActionState, formData: FormData) => {
    const result = await confirmPaydayCheckinAction(previous, formData);
    if (result?.ok) toast.success(result.message ?? t.checkinConfirmed);
    return result;
  };
  const [state, formAction, pending] = useActionState(confirmAndAnnounce, null);
  const handled = useRef<number | undefined>(undefined);
  // What the server measured when it last refused, kept alongside the plan that
  // produced it. The figures further down come from the rates this dialog
  // rendered with, and a rate refresh between render and submit can move
  // `available` across zero - the server then waits for an acknowledgement this
  // dialog never drew a checkbox for. Holding its verdict lets the user tick
  // the box and confirm instead of having to reload.
  const [serverVerdict, setServerVerdict] = useState<{
    at?: number;
    plan: PaydayCheckinDraft;
    value: PaydayAcknowledgementState | null;
  }>({ plan: draft, value: null });

  // Re-seed from the freshest server-loaded draft every time the dialog
  // opens. Adjusting state during render (rather than in an effect) avoids
  // an extra committed render with stale values - see
  // https://react.dev/learn/you-might-not-need-an-effect#adjusting-some-state-when-a-prop-changes
  const [prevOpen, setPrevOpen] = useState(open);
  if (open !== prevOpen) {
    setPrevOpen(open);
    if (open) {
      setPlan(draft);
      setStep(1);
      setStepDir(1);
      setAcknowledgedDeficit(false);
      setAcknowledgedZeroBuffer(false);
      setServerVerdict({ plan: draft, value: null });
    }
  }

  useEffect(() => {
    if (!state || state.at === handled.current) return;
    handled.current = state.at;
    if (state.ok) {
      onOpenChange(false);
      return;
    }
  }, [state, onOpenChange]);

  // Adjusted during render rather than in an effect, the same pattern as the
  // reopen reset above.
  if (state && state.at !== serverVerdict.at) {
    setServerVerdict({ at: state.at, plan, value: state.acknowledgements ?? null });
  } else if (serverVerdict.value !== null && plan !== serverVerdict.plan) {
    // Edited since; the server's verdict no longer describes this plan.
    setServerVerdict({ at: serverVerdict.at, plan, value: null });
  }
  const serverAcknowledgements = serverVerdict.value;

  const totalIncome = round2(
    plan.accounts.reduce(
      (sum, a) => sum + convert(a.incomeEntered, a.currency, plan.displayCurrency, rates),
      0,
    ),
  );
  // Step 3's buffer is per account and computed, never typed, so it is derived
  // here from the income entered in step 2 and what each subscription and
  // recurring contribution takes from which account - exactly what
  // confirmPaydayCheckin() recomputes server-side.
  const bufferPlan = useMemo(
    () =>
      draftAccountBuffers(
        {
          accounts: plan.accounts,
          subscriptions: plan.subscriptions,
          contributions: plan.contributions,
          bufferPercent: plan.bufferPercent,
          displayCurrency: plan.displayCurrency,
        },
        rates,
      ),
    [plan.accounts, plan.subscriptions, plan.contributions, plan.bufferPercent, plan.displayCurrency, rates],
  );
  const plannedBuffer = bufferPlan.total;
  // Each goal's per-account draws come from the headroom the buffer view
  // leaves each account, so they follow every income edit in step 2 and every
  // subscription move in step 3 just as the buffers do. Only a row the user
  // has edited (held) stays put - and what it is held at is what the goals
  // below it see taken from the pool, so editing one goal's row recomputes
  // every goal after it. Server-side, confirmPaydayCheckin() runs the same
  // planGoalFunding() over the draft alone for the recommended figures.
  // A goal reached since the plan was confirmed takes its confirmed draws from
  // the pool first, as confirm does, and is not offered for editing.
  const goalFunding = useMemo(() => {
    const options = { displayCurrency: plan.displayCurrency, rates };
    const reached = reachedGoalFunding(plan.reachedGoals);
    const fundingPlans = planGoalFunding(
      [...reached, ...plan.goals.map((g) => ({ goalId: g.goalId, amount: g.recommendedAmount, funding: g.funding }))],
      bufferPlan.accounts,
      options,
    );
    return new Map(
      plan.goals.map((g, index) => [
        g.goalId,
        resolveGoalFunding(fundingPlans[reached.length + index], g.funding, options),
      ]),
    );
  }, [plan.goals, plan.reachedGoals, bufferPlan.accounts, plan.displayCurrency, rates]);
  // Which other account to draw from to close each flagged account's
  // reconciliation gap - see suggestCoverShortfall. Keyed by the flagged
  // account so Step 3 can look its suggestion up next to that account's
  // warning; an account with no suggestion (nothing safe to draw from) has no
  // entry.
  const coverShortfallByAccount = useMemo(() => {
    const options = { displayCurrency: plan.displayCurrency, rates };
    const entries: [string, CoverShortfallSuggestion][] = [];
    for (const account of bufferPlan.accounts) {
      if (!account.belowReported) continue;
      const suggestion = suggestCoverShortfall(account.accountId, bufferPlan.accounts, options);
      if (suggestion) entries.push([account.accountId, suggestion]);
    }
    return new Map(entries);
  }, [bufferPlan.accounts, plan.displayCurrency, rates]);
  const [coverTransfer, setCoverTransfer] = useState<CoverShortfallSuggestion | null>(null);
  // A goal's total is the live sum of its rows, never entered on its own.
  const goalPlanTotal = round2(
    [...goalFunding.values()].reduce((sum, funding) => sum + funding.total, 0) +
      plan.reachedGoals.reduce((sum, goal) => sum + goal.plannedAmount, 0),
  );
  const essentialFixedTotal = round2(plan.essentialCategories.reduce((sum, c) => sum + c.plannedAmount, 0));
  // K4 over the plan being drafted (src/lib/flexible-room.ts): what the
  // accounts really support caps it (AccountBufferBreakdown.reconciliationGap,
  // 0 when Step 1 flagged nothing), a carryover from a period still running
  // is shown but not counted, and Step 1's balances are the cushion beside it.
  const room = draftFlexibleRoom({
    totalIncome,
    oneOffIncome: plan.oneOffIncome,
    includedCarryover: plan.includedCarryover,
    carryoverProvisional: plan.carryoverProvisional,
    availableCarryover: plan.availableCarryover,
    subscriptionsTotal: plan.subscriptionsTotal,
    contributionsTotal: plan.contributionsTotal,
    goalPlanTotal,
    essentialFixedTotal,
    buffers: bufferPlan,
    accounts: plan.accounts,
    displayCurrency: plan.displayCurrency,
    rates,
  });
  const available = room.available;
  // Step 4's rows follow `available` the way the buffers and goal draws above
  // follow the income: the draft carries each category's raw suggestion, and
  // it is scaled here, live, so it tracks every income edit in step 2 and
  // every commitment change in step 3. An unedited row is planned at that
  // scaled figure; a held row (edited, or seeded from a saved budget) keeps
  // its own. These resolved rows are what the payload below sends.
  const flexibleCategories = useMemo(
    () => resolveFlexibleCategories(plan.flexibleCategories, available),
    [plan.flexibleCategories, available],
  );
  const flexibleTotal = round2(flexibleCategories.reduce((sum, c) => sum + c.plannedAmount, 0));
  const needsDeficitAck =
    available < 0 ||
    flexibleTotal > Math.max(0, available) ||
    (serverAcknowledgements?.needsDeficitAck ?? false);
  const needsZeroBufferAck =
    plannedBuffer <= 0 || (serverAcknowledgements?.needsZeroBufferAck ?? false);
  // What confirming does to each account's paycheck row (archived accounts are
  // left as they stand): a new row for what the income holds beyond the
  // deposits already in the ledger, the one already recorded updated, or
  // that one removed when nothing is left beyond them - and those deposits
  // adopted as they are.
  const editable = plan.accounts.filter((a) => !a.readOnly);
  const beyondLedger = (a: (typeof editable)[number]) => round2(a.incomeEntered - a.ledgerDepositsTotal) > 0;
  const incomeChanges = {
    created: editable.filter((a) => beyondLedger(a) && !a.hasIncomeTransaction).length,
    updated: editable.filter((a) => beyondLedger(a) && a.hasIncomeTransaction).length,
    removed: editable.filter((a) => !beyondLedger(a) && a.hasIncomeTransaction).length,
    adopted: editable.reduce((sum, a) => sum + a.ledgerDeposits.length, 0),
  };
  const budgetCount = plan.essentialCategories.length + plan.flexibleCategories.length;
  const allocatedCategoryCount = [...plan.essentialCategories, ...flexibleCategories].filter(
    (c) => c.plannedAmount > 0,
  ).length;
  const stepTitles = [t.step1Title, t.step2Title, t.step3Title, t.step4Title, t.step5Title];

  function updateAccount(accountId: string, patch: Partial<PaydayCheckinDraft["accounts"][number]>) {
    setPlan((prev) => ({
      ...prev,
      accounts: prev.accounts.map((a) => (a.accountId === accountId ? { ...a, ...patch } : a)),
    }));
  }
  /** Holds one account's draw for a goal at the user's figure, in that account's own currency. */
  function updateGoalFunding(goalId: string, accountId: string, plannedAmount: number) {
    setPlan((prev) => ({
      ...prev,
      goals: prev.goals.map((g) =>
        g.goalId === goalId
          ? {
              ...g,
              funding: [
                ...g.funding.filter((row) => row.accountId !== accountId),
                { accountId, plannedAmount, held: true },
              ],
            }
          : g,
      ),
    }));
  }
  function updateEssential(categoryId: string, plannedAmount: number) {
    setPlan((prev) => ({
      ...prev,
      essentialCategories: prev.essentialCategories.map((c) =>
        c.categoryId === categoryId ? { ...c, plannedAmount } : c,
      ),
    }));
  }
  /** Holds one category's planned amount at the user's figure, so it stops following the live suggestion. */
  function updateFlexible(categoryId: string, plannedAmount: number) {
    setPlan((prev) => ({
      ...prev,
      flexibleCategories: prev.flexibleCategories.map((c) =>
        c.categoryId === categoryId ? { ...c, plannedAmount, held: true } : c,
      ),
    }));
  }

  /**
   * Repoints a subscription at another account through the Recurring page's own
   * write path, and moves it in the open wizard right away so every affected
   * account's buffer recalculates without a reload. A rejected write puts the
   * row back where it was rather than leaving the step showing a change the
   * database never took.
   */
  async function reassignSubscription(recurringItemId: string, accountId: string) {
    const previousAccountId =
      plan.subscriptions.find((s) => s.recurringItemId === recurringItemId)?.accountId ?? null;
    if (previousAccountId === accountId) return;
    const moveTo = (target: string | null) =>
      setPlan((prev) => ({
        ...prev,
        subscriptions: prev.subscriptions.map((s) =>
          s.recurringItemId === recurringItemId ? { ...s, accountId: target } : s,
        ),
      }));

    moveTo(accountId);
    setReassigningItemId(recurringItemId);
    const formData = new FormData();
    formData.set("id", recurringItemId);
    formData.set("accountId", accountId);
    const result = await reassignRecurringAccountAction(null, formData);
    setReassigningItemId(null);
    if (result?.error) {
      moveTo(previousAccountId);
      toast.error(result.error);
    }
  }

  // Step 2 holds until every one-off part is between 0 and its income - the
  // same rule the confirm's schema applies (oneOffIncomeIssue) - and no income
  // is below the deposits the ledger already holds for it, which confirm
  // refuses (ledgerDepositsIssue).
  const incomeValid = plan.accounts.every(
    (a) =>
      oneOffIncomeIssue(a.incomeEntered, a.oneOffIncome) === null &&
      (a.readOnly || ledgerDepositsIssue(a.incomeEntered, a.ledgerDepositsTotal) === null),
  );
  const canConfirm =
    incomeValid &&
    (!needsDeficitAck || acknowledgedDeficit) &&
    (!needsZeroBufferAck || acknowledgedZeroBuffer);

  const payload = JSON.stringify({
    year: plan.periodRef.year,
    month: plan.periodRef.month,
    period: plan.periodRef.period,
    accounts: plan.accounts.map((a) => ({
      accountId: a.accountId,
      reportedBalance: a.reportedBalance,
      incomeEntered: a.incomeEntered,
      oneOffIncome: a.oneOffIncome,
      incomeNote: a.incomeNote || null,
    })),
    // What is on screen: every row of every goal, in each account's own currency.
    goals: plan.goals.map((g) => ({
      goalId: g.goalId,
      funding: (goalFunding.get(g.goalId)?.rows ?? []).map((row) => ({
        accountId: row.accountId,
        plannedAmount: row.plannedAmount,
      })),
    })),
    essentialCategories: plan.essentialCategories.map((c) => ({
      categoryId: c.categoryId,
      plannedAmount: c.plannedAmount,
    })),
    flexibleCategories: flexibleCategories.map((c) => ({
      categoryId: c.categoryId,
      plannedAmount: c.plannedAmount,
    })),
    includedCarryover: plan.includedCarryover,
    carryoverIncluded: plan.carryoverIncluded,
    acknowledgedDeficit,
    acknowledgedZeroBuffer,
    checkinVersion: plan.checkinVersion,
    depositsVersion: plan.depositsVersion,
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {/* overflow-hidden replaces DialogContent's own overflow-y-auto (cn()'s
          tailwind-merge drops the base class rather than stacking a second
          scroll region on it), leaving the step-content div below as the only
          scroller so this dialog's header and footer stay put. */}
      {/* Below sm the wizard is not the bottom sheet every other dialog is
          but the whole screen: pinned to all four edges, so the step window
          takes everything the header and footer leave and the footer sits at
          the same place on every step. It keeps the sheet's slide from and
          to the bottom edge, at the steps' own 200ms --ease-out (.step-enter)
          rather than the sheet's 100ms. A full-screen surface has no edge to
          outline, and in standalone mode the status bar overlaps its top, so
          the ring goes and the header and close button clear the inset. */}
      <DialogContent className="flex flex-col overflow-hidden sm:max-w-2xl max-sm:inset-0 max-sm:h-dvh max-sm:max-h-none max-sm:rounded-none max-sm:pt-[calc(1rem+env(safe-area-inset-top))] max-sm:ring-0 max-sm:duration-200 max-sm:ease-(--ease-out) max-sm:[&>[data-slot=dialog-close]]:top-[calc(0.5rem+env(safe-area-inset-top))]">
        <DialogHeader>
          {/* On a phone the period leaves the title, which is what used to
              wrap it under the close button, and becomes the description's
              first line; progress is the PeriodRail, one block per step,
              with the step count kept for screen readers. */}
          <DialogTitle>
            <span className="max-sm:hidden">{t.wizardTitle(formatPeriodLong(plan.period, locale))}</span>
            <span className="sm:hidden">{t.wizardName}</span>
          </DialogTitle>
          <PeriodRail totalDays={STEP_COUNT} elapsed={step - 1} compact className="w-24 sm:hidden" />
          <DialogDescription>
            <span className="block sm:hidden">{formatPeriodLong(plan.period, locale)}</span>
            <span className="max-sm:sr-only">{t.stepOf(step, STEP_COUNT)} · </span>
            <span className="max-sm:block">{stepTitles[step - 1]}</span>
          </DialogDescription>
        </DialogHeader>

        <form
          action={formAction}
          className="flex min-h-0 flex-1 flex-col gap-4"
          onKeyDown={(event) => {
            if (event.key !== "Enter" || step >= STEP_COUNT) return;
            if (event.nativeEvent.isComposing) return;
            if ((event.target as HTMLElement).closest("button")) return;
            event.preventDefault();
          }}
        >
          <input type="hidden" name="payload" value={payload} />
          {/* Keyed on `step` so each step mounts fresh: that is what lets
              @starting-style animate the entrance, and it also resets this
              scroller to the top - without the key, advancing from a
              scrolled-down step 3 opened step 4 part-way down. On a phone it
              is also the containing block for the hidden native inputs Radix
              renders beside each Select and Switch (position: absolute):
              positioned against DialogContent instead, they gave the
              full-screen sheet a scroll range of its own under
              overflow-hidden, and focusing a field near the end of a step
              could slide the header and footer up out of place. */}
          <div
            key={step}
            className={cn(
              "step-enter min-h-0 flex-1 overflow-y-auto pr-1 max-sm:relative",
              stepDir > 0 ? "step-enter-forward" : "step-enter-back",
            )}
          >
            {step === 1 ? (
              <StepBalances
                accounts={plan.accounts}
                ledgerDate={toISODate(draft.ledgerDate)}
                onChange={(accountId, reportedBalance) => updateAccount(accountId, { reportedBalance })}
                t={t}
              />
            ) : null}
            {step === 2 ? (
              <StepIncome
                accounts={plan.accounts}
                totalIncome={totalIncome}
                displayCurrency={plan.displayCurrency}
                onChange={updateAccount}
                t={t}
              />
            ) : null}
            {step === 3 ? (
              <StepCommitments
                accounts={plan.accounts}
                subscriptions={plan.subscriptions}
                contributions={plan.contributions}
                wontPost={plan.wontPost}
                reasonText={(reason) => skipReasonLabel(reason, getDictionary(locale).dashboard)}
                goals={plan.goals}
                reachedGoals={plan.reachedGoals}
                essentialCategories={plan.essentialCategories}
                displayCurrency={plan.displayCurrency}
                bufferPlan={bufferPlan}
                plannedBuffer={plannedBuffer}
                reassigningItemId={reassigningItemId}
                onReassignSubscription={reassignSubscription}
                availableCarryover={plan.availableCarryover}
                carryoverBasis={plan.carryoverBasis}
                carryoverProvisional={plan.carryoverProvisional}
                carryoverAdjustment={plan.carryoverAdjustment}
                incomeAdjustment={plan.incomeAdjustment}
                oneOffIncome={room.oneOffIncome}
                oneOffIncomeCount={plan.oneOffIncomeCount ?? 0}
                includedCarryover={plan.includedCarryover}
                carryoverIncluded={plan.carryoverIncluded}
                room={room}
                totalIncome={totalIncome}
                subscriptionsTotal={plan.subscriptionsTotal}
                contributionsTotal={plan.contributionsTotal}
                goalPlanTotal={goalPlanTotal}
                essentialFixedTotal={essentialFixedTotal}
                available={available}
                goalFunding={goalFunding}
                onGoalFundingChange={updateGoalFunding}
                coverShortfallByAccount={coverShortfallByAccount}
                onCoverShortfall={setCoverTransfer}
                onEssentialChange={updateEssential}
                onCarryoverChange={(included) =>
                  setPlan((prev) => ({
                    ...prev,
                    carryoverIncluded: included,
                    includedCarryover: included ? prev.availableCarryover : 0,
                  }))
                }
                pickAnAccountLabel={common.pickAnAccount}
                t={t}
              />
            ) : null}
            {step === 4 ? (
              <StepFlexible
                categories={flexibleCategories}
                rawSuggestions={plan.flexibleCategories}
                displayCurrency={plan.displayCurrency}
                available={available}
                cushion={room.cushion}
                onChange={updateFlexible}
                t={t}
                periodKey={plan.period.key}
                locale={locale}
              />
            ) : null}
            {step === 5 ? (
              <StepConfirm
                incomeChanges={incomeChanges}
                totalIncome={totalIncome}
                unallocated={Math.max(0, round2(available - flexibleTotal))}
                cushion={room.cushion}
                budgetCount={budgetCount}
                allocatedCategoryCount={allocatedCategoryCount}
                displayCurrency={plan.displayCurrency}
                needsDeficitAck={needsDeficitAck}
                acknowledgedDeficit={acknowledgedDeficit}
                onAcknowledgeDeficitChange={setAcknowledgedDeficit}
                needsZeroBufferAck={needsZeroBufferAck}
                acknowledgedZeroBuffer={acknowledgedZeroBuffer}
                onAcknowledgeZeroBufferChange={setAcknowledgedZeroBuffer}
                isEditingConfirmed={plan.isEditingConfirmed}
                formError={state?.error ?? null}
                t={t}
              />
            ) : null}
          </div>

          {/* The figure every edit in steps 3 and 4 moves, kept in view on a
              phone while the step scrolls - Step 3's own summary is several
              screens below its first input there. The same `available` the
              summary card shows, not a second computation; -mb-4 cancels the
              form's gap so it sits directly on the footer. */}
          {step === 3 || step === 4 ? (
            <div className="-mx-4 -mb-4 flex justify-between gap-3 border-t px-4 py-2.5 text-sm font-medium sm:hidden">
              <span>{t.summaryAvailable}</span>
              <span className={available < 0 ? "figure text-[var(--critical)]" : "figure"}>
                {formatMoney(available, plan.displayCurrency)}
              </span>
            </div>
          ) : null}

          <DialogFooter className="items-center sm:justify-between">
            <div className="flex gap-2">
              {step > 1 ? (
                <Button type="button" variant="ghost" onClick={() => goToStep(step - 1)}>
                  {t.back}
                </Button>
              ) : (
                <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
                  {common.cancel}
                </Button>
              )}
            </div>
            {step < STEP_COUNT ? (
              <Button type="button" disabled={step === 2 && !incomeValid} onClick={() => goToStep(step + 1)}>
                {t.next}
              </Button>
            ) : (
              <SubmitButton pending={pending} disabled={!canConfirm}>
                {t.confirmPlan}
              </SubmitButton>
            )}
          </DialogFooter>
        </form>
      </DialogContent>

      {/* Nested on top of the wizard, the same controlled-open, no-trigger
          pattern transaction-table.tsx uses for an edit: the user still
          reviews and submits it themselves, this only supplies better
          defaults than empty fields (see suggestCoverShortfall). */}
      {coverTransfer ? (
        <TransferDialog
          accounts={plan.accounts.map((a) => ({ id: a.accountId, name: a.name, currency: a.currency }))}
          locale={locale}
          open
          onOpenChange={(next) => !next && setCoverTransfer(null)}
          values={{
            // The server's today, not the browser's UTC date: after 8pm in
            // Santo Domingo the two are different days.
            date: toISODate(draft.today),
            fromAccountId: coverTransfer.sourceAccountId,
            toAccountId: coverTransfer.gapAccountId,
            amount: coverTransfer.amount,
            currency: coverTransfer.sourceCurrency,
            receivedAmount: coverTransfer.receivedAmount,
          }}
        />
      ) : null}
    </Dialog>
  );
}
