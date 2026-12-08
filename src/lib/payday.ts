/**
 * Pure calculation logic for the payday check-in / smart budget planner.
 * No I/O here - src/lib/data/payday.ts assembles the inputs from Prisma and
 * src/server/actions/payday.ts recomputes the same functions server-side
 * before persisting a confirmed plan, so the numbers a user sees are always
 * exactly what gets written.
 */
import { convert, type RateTable } from "@/lib/currency";
import { cushionFrom, flexibleRoomFrom, type FlexibleRoom } from "@/lib/flexible-room";
import { round2 } from "@/lib/money";

import type {
  PaydayCheckinDraft,
  PaydayCommittedDraft,
  PaydayGoalFundingDraft,
  PaydayReachedGoalDraft,
} from "@/lib/data/payday";

/**
 * The protected buffer an account keeps out of the income it receives in a
 * period: max(bufferPercent% of that income, the configured floor), but never
 * more than the income itself - the buffer protects what the account
 * received, so the floor applies only up to it. An account projecting a few
 * cents of interest keeps those cents, not the whole floor; one receiving
 * nothing keeps nothing. The one formula every reader uses: the check-in's
 * per-account buffers (planAccountBuffers), Afford's projection and through
 * it the "From Afford" re-check and the Recurring form's room check.
 * Confirmed check-ins keep the BUFFER rows they stored (K4).
 */
export function defaultProtectedBuffer(
  incomeTotal: number,
  bufferPercent: number,
  floorAmount: number,
): number {
  const income = Math.max(0, incomeTotal);
  const percentOfIncome = (income * bufferPercent) / 100;
  return round2(Math.min(income, Math.max(percentOfIncome, floorAmount)));
}

export { availableForFlexibleCategories, type FlexibleInput } from "@/lib/flexible-room";

/**
 * K8: Step 1's comparison for one account - the ledger the day before this
 * period's pay landed (`expected`, reconciliationLedger in
 * src/lib/data/payday.ts), what the user reports the account held then, and
 * the difference. A check only (decision 5.1): nothing in the plan reads the
 * difference. Only a reported balance below zero lowers the plan, as the cap
 * (AccountBufferPlan.reportedGap), which is about the money reported, not
 * about the ledger.
 */
export function reconciliation(expected: number, reported: number): { expected: number; reported: number; difference: number } {
  return { expected: round2(expected), reported: round2(reported), difference: round2(reported - expected) };
}

/** A reached goal's confirmed draws as planGoalFunding input, at what each still holds (heldGoalRows): held on the accounts they came from, so the goals after it share what is left. */
export function reachedGoalFunding(
  reached: readonly Pick<PaydayReachedGoalDraft, "goalId" | "plannedAmount" | "rows">[],
): { goalId: string; amount: number; funding: PaydayGoalFundingDraft[] }[] {
  return reached.map((goal) => ({
    goalId: goal.goalId,
    amount: goal.plannedAmount,
    funding: goal.rows
      .filter((row): row is typeof row & { accountId: string } => row.accountId !== null)
      .map((row) => ({ accountId: row.accountId, plannedAmount: row.heldAmount ?? row.plannedAmount, held: true })),
  }));
}

export interface PaydayDraftSummary {
  /** Every account's entered income converted into draft.displayCurrency. */
  totalIncome: number;
  goalPlanTotal: number;
  essentialFixedTotal: number;
  flexibleTotal: number;
  /** availableForFlexibleCategories() over the draft - negative when the plan is over-committed. */
  available: number;
  /** The reconciliation gap that capped `available` (draftAccountBuffers().reconciliationGap); 0 when nothing did. */
  reconciliationGap: number;
  /** K4 over the draft ("projected": the plan being drafted), every line of it. */
  room: FlexibleRoom;
}

/**
 * What each committed row takes from which account this period, in the
 * shape planAccountBuffers() reads: its outstanding occurrences from the
 * item's own account (so reassigning the item in Step 3 moves them), and each
 * occurrence already posted or paid from the account the money actually left
 * (which reassigning cannot change). Subscriptions and recurring
 * contributions alike: both leave the account out of the income being
 * planned.
 */
export function commitmentPortions(
  rows: readonly Pick<
    PaydayCommittedDraft,
    "recurringItemId" | "accountId" | "outstandingNativeAmount" | "currency" | "paidPortions" | "outstandingInAccount"
  >[],
): AccountBufferSubscription[] {
  return rows.flatMap((row) => [
    ...(row.outstandingNativeAmount > 0
      ? [
          {
            recurringItemId: row.recurringItemId,
            accountId: row.accountId,
            // Exact in the account's currency when an earmark covers part of it.
            nativeAmount: row.outstandingInAccount?.amount ?? row.outstandingNativeAmount,
            currency: row.outstandingInAccount?.currency ?? row.currency,
          },
        ]
      : []),
    ...row.paidPortions.map((portion) => ({
      recurringItemId: row.recurringItemId,
      accountId: portion.accountId,
      nativeAmount: portion.amount,
      currency: portion.currency,
    })),
  ]);
}

/**
 * The per-account buffer view for a draft, from the same rows the wizard
 * shows: each account's Step 2 income and Step 1 reported balance, and what
 * the period's subscriptions and recurring contributions take from it (see
 * commitmentPortions). The one mapping the dialog's live Step 3 and
 * summarizePaydayDraft's read-only summary both use, so the gap that caps the
 * summary is the gap Step 3 showed.
 */
export function draftAccountBuffers(
  draft: Pick<PaydayCheckinDraft, "accounts" | "subscriptions" | "contributions" | "bufferPercent" | "displayCurrency">,
  rates: RateTable,
): AccountBufferBreakdown {
  return planAccountBuffers(
    draft.accounts.map((account) => ({
      accountId: account.accountId,
      name: account.name,
      currency: account.currency,
      income: account.incomeEntered,
      bufferFloor: account.bufferFloor,
      reportedBalance: account.reportedBalance,
    })),
    commitmentPortions([...draft.subscriptions, ...draft.contributions]),
    { bufferPercent: draft.bufferPercent, displayCurrency: draft.displayCurrency, rates },
  );
}

/**
 * K4 over a check-in being drafted (src/lib/flexible-room.ts, "projected"):
 * the income typed in Step 2, the one-off income the period has received
 * (PaydayCheckinDraft.oneOffIncome), the carryover switched on in Step 3, the
 * period's whole commitments, the goal and essential rows as they stand, the
 * per-account buffers and the reconciliation cap Step 3 shows, and Step 1's
 * reported balances as the cushion. A carryover from a period that has not
 * ended yet is shown as provisional and counted as 0 (decision 3): the
 * wizard's Step 3 and summarizePaydayDraft both read it here, so the figure
 * on screen is the figure confirm measures.
 */
export function draftFlexibleRoom(input: {
  totalIncome: number;
  /** One-off income received in the period (PaydayCheckinDraft.oneOffIncome); absent reads as 0. */
  oneOffIncome?: number;
  includedCarryover: number;
  carryoverProvisional: boolean;
  availableCarryover: number;
  subscriptionsTotal: number;
  contributionsTotal: number;
  goalPlanTotal: number;
  essentialFixedTotal: number;
  buffers: Pick<AccountBufferBreakdown, "total" | "reconciliationGap">;
  accounts: readonly { reportedBalance: number; currency: string }[];
  displayCurrency: string;
  rates: RateTable;
}): FlexibleRoom {
  const included = input.includedCarryover > 0;
  const cap = input.buffers.reconciliationGap;
  return flexibleRoomFrom("projected", {
    income: input.totalIncome,
    oneOffIncome: input.oneOffIncome ?? 0,
    carryover: input.carryoverProvisional ? 0 : input.includedCarryover,
    provisionalCarryover: input.carryoverProvisional && included ? input.availableCarryover : 0,
    subscriptions: input.subscriptionsTotal,
    contributions: input.contributionsTotal,
    goalPlan: input.goalPlanTotal,
    essential: input.essentialFixedTotal,
    buffer: input.buffers.total,
    cap,
    cushion: cushionFrom(
      input.accounts.map((account) => convert(account.reportedBalance, account.currency, input.displayCurrency, input.rates)),
      cap,
    ),
  });
}

/**
 * The headline figures for a check-in draft, in draft.displayCurrency: K4
 * over the draft as it stands (draftFlexibleRoom), so the figures are the
 * ones Step 3 shows for it before anything is edited. The confirmed card and
 * the Dashboard's "Recommended" read a confirmed period's room instead
 * (src/lib/data/flexible-room.ts), which re-reading this draft once agrees
 * with while the settings and rates are those it was confirmed with.
 */
export function summarizePaydayDraft(draft: PaydayCheckinDraft, rates: RateTable): PaydayDraftSummary {
  const totalIncome = round2(
    draft.accounts.reduce(
      (sum, a) => sum + convert(a.incomeEntered, a.currency, draft.displayCurrency, rates),
      0,
    ),
  );
  // Goal and category planned amounts are already in draft.displayCurrency.
  // A goal reached since the plan was confirmed keeps its confirmed draw:
  // that money was committed, and most likely moved, in this period.
  const goalPlanTotal = round2(
    draft.goals.reduce((sum, g) => sum + g.plannedAmount, 0) +
      draft.reachedGoals.reduce((sum, g) => sum + g.plannedAmount, 0),
  );
  const essentialFixedTotal = round2(
    draft.essentialCategories.reduce((sum, c) => sum + c.plannedAmount, 0),
  );
  const buffers = draftAccountBuffers(draft, rates);
  const room = draftFlexibleRoom({
    totalIncome,
    oneOffIncome: draft.oneOffIncome ?? 0,
    includedCarryover: draft.includedCarryover,
    carryoverProvisional: draft.carryoverProvisional ?? false,
    availableCarryover: draft.availableCarryover,
    subscriptionsTotal: draft.subscriptionsTotal,
    contributionsTotal: draft.contributionsTotal,
    goalPlanTotal,
    essentialFixedTotal,
    // The draft's own buffer figure, as it always was: a hand-built draft
    // may carry one that differs from its accounts' recomputed total.
    buffers: { total: draft.plannedBuffer, reconciliationGap: buffers.reconciliationGap },
    accounts: draft.accounts,
    displayCurrency: draft.displayCurrency,
    rates,
  });
  const available = room.available;
  // The flexible rows as the wizard would show them: an unheld row's planned
  // amount is the suggestion scaled to this same available figure.
  const flexibleTotal = round2(
    resolveFlexibleCategories(draft.flexibleCategories, available).reduce((sum, c) => sum + c.plannedAmount, 0),
  );
  return {
    totalIncome,
    goalPlanTotal,
    essentialFixedTotal,
    flexibleTotal,
    available,
    reconciliationGap: buffers.reconciliationGap,
    room,
  };
}

export interface FlexibleSuggestion {
  id: string;
  suggested: number;
}

export interface ScaledFlexibleSuggestion extends FlexibleSuggestion {
  scaled: number;
}

/**
 * Scales suggested flexible-category amounts down proportionally so they never
 * sum past `available`. If available <= 0, every suggestion scales to 0 - the
 * planner must not suggest spending money that doesn't exist. If the raw
 * suggestions already fit, they pass through unscaled. Scaled amounts sum to
 * exactly `available`: each row is rounded to the cent on its own, which can
 * land the set a cent above or below, so the largest row absorbs the
 * difference - the same reconciliation seedGoalFunding applies to a goal's
 * per-account split. Without it a plan that only followed the suggestions
 * could read as over-allocated by a cent.
 */
export function scaleFlexibleSuggestions(
  suggestions: FlexibleSuggestion[],
  available: number,
): ScaledFlexibleSuggestion[] {
  if (available <= 0) {
    return suggestions.map((s) => ({ ...s, scaled: 0 }));
  }
  const total = suggestions.reduce((sum, s) => sum + s.suggested, 0);
  if (total <= available || total === 0) {
    return suggestions.map((s) => ({ ...s, scaled: round2(s.suggested) }));
  }
  const factor = available / total;
  const scaled = suggestions.map((s) => round2(s.suggested * factor));
  const largest = suggestions.reduce(
    (best, s, index) => (s.suggested > suggestions[best].suggested ? index : best),
    0,
  );
  const others = scaled.reduce((sum, value, index) => (index === largest ? sum : sum + value), 0);
  scaled[largest] = round2(available - others);
  if (scaled[largest] >= 0) return suggestions.map((s, index) => ({ ...s, scaled: scaled[index] }));
  // The other rows' rounding took more than there is (ten suggestions of 1
  // against 0.05 each round up to 0.01): the largest row would go negative,
  // and a negative budget can never be confirmed. Share the cents instead:
  // every row rounded down, and the cents left go one each to the rows that
  // lost the most to rounding, larger suggestions first on a tie - never
  // below 0, and summing to exactly `available`.
  const cents = Math.round(available * 100);
  const exact = suggestions.map((s) => (s.suggested * cents) / total);
  const floored = exact.map((value) => Math.floor(value + 1e-9));
  let left = cents - floored.reduce((sum, value) => sum + value, 0);
  const order = suggestions
    .map((s, index) => ({ index, fraction: exact[index] - floored[index], suggested: s.suggested }))
    .sort((a, b) => b.fraction - a.fraction || b.suggested - a.suggested || a.index - b.index);
  for (const entry of order) {
    if (left <= 0) break;
    floored[entry.index] += 1;
    left -= 1;
  }
  return suggestions.map((s, index) => ({ ...s, scaled: floored[index] / 100 }));
}

export interface FlexibleCategoryRow {
  categoryId: string;
  /** The raw suggestion from getCategorySuggestions(), before any scaling. */
  suggestedAmount: number;
  plannedAmount: number;
  /** plannedAmount is the user's own figure (or an earlier confirmation's) rather than the live suggestion. */
  held: boolean;
}

/**
 * The rows Step 4 shows, resolved against `available` the same way Step 3's
 * goal rows are resolved against the live account headroom: every suggestion
 * scaled by scaleFlexibleSuggestions() so the set never asks for more than is
 * available, an unedited row planned at that scaled figure, and a held row at
 * the user's own. The draft carries the raw suggestions because `available`
 * depends on the income Step 2 records, which the server does not know when
 * it builds the draft - scaling there froze every suggestion at 0 until the
 * wizard was reopened after confirming.
 */
export function resolveFlexibleCategories<T extends FlexibleCategoryRow>(
  categories: T[],
  available: number,
): T[] {
  const scaledById = new Map(
    scaleFlexibleSuggestions(
      categories.map((c) => ({ id: c.categoryId, suggested: c.suggestedAmount })),
      available,
    ).map((s) => [s.id, s.scaled]),
  );
  return categories.map((category) => {
    const suggestedAmount = scaledById.get(category.categoryId) ?? 0;
    return {
      ...category,
      suggestedAmount,
      plannedAmount: category.held ? category.plannedAmount : suggestedAmount,
    };
  });
}

/**
 * Which note Step 4 opens with (B40): "no_history" when no category has a
 * suggestion at all, "deficit" when there is history but the plan has no
 * room, so every suggestion scaled to 0 - telling a user in deficit they
 * have no history would be false - and none otherwise.
 */
export function flexibleStepNote(
  raw: readonly Pick<FlexibleCategoryRow, "suggestedAmount">[],
  resolved: readonly Pick<FlexibleCategoryRow, "suggestedAmount">[],
  available: number,
): "no_history" | "deficit" | null {
  if (raw.length === 0) return null;
  if (!raw.some((row) => row.suggestedAmount > 0)) return "no_history";
  if (available <= 0 && !resolved.some((row) => row.suggestedAmount > 0)) return "deficit";
  return null;
}

export interface AccountBufferAccount {
  accountId: string;
  name: string;
  currency: string;
  /** Income entered for this account in this check-in, in the account's own currency. */
  income: number;
  /** The configured buffer floor, converted to the account's own currency. */
  bufferFloor: number;
  /**
   * Step 1's reported balance for this account, in its own currency: the
   * balance *before* this check-in's income, the same convention Step 1
   * reconciles against (see reconciliationLedger in src/lib/data/payday.ts). Absent
   * or null when the caller has no reported balance to reconcile with.
   */
  reportedBalance?: number | null;
}

/**
 * What one subscription or recurring contribution takes from one account this
 * period (see commitmentPortions): a row may have several, one per account
 * its occurrences leave from.
 */
export interface AccountBufferSubscription {
  recurringItemId: string;
  /** The account this part leaves from - null while the item has none. */
  accountId: string | null;
  /** In `currency`. */
  nativeAmount: number;
  currency: string;
}

/** One account's own protected buffer and how its due subscriptions sit against it. Every amount is in the account's own currency. */
export interface AccountBufferPlan {
  accountId: string;
  name: string;
  currency: string;
  income: number;
  /** What this period's subscriptions and recurring contributions take from this account, posted and paid ones included, converted to its currency. */
  commitmentsTotal: number;
  /** defaultProtectedBuffer() applied to this account's income alone. */
  suggestedBuffer: number;
  /** income - commitmentsTotal: what the period's commitments leave. */
  remaining: number;
  /** remaining - suggestedBuffer. Negative means the buffer would be breached. */
  headroom: number;
  /** How far below its own buffer this account would land - 0 when it stays above. */
  shortfall: number;
  belowBuffer: boolean;
  /** The account with the most room to take a subscription over, when this one is short and another has any. */
  suggestedAccountId: string | null;
  suggestedAccountName: string | null;
  recurringItemIds: string[];
  /** AccountBufferAccount.reportedBalance as given; null when none was. */
  reportedBalance: number | null;
  /**
   * What the account can really put toward goals and categories this period:
   * reportedBalance + income - commitmentsTotal - suggestedBuffer. The same
   * shape as `headroom`, but starting from what the account actually held
   * before the pay landed instead of assuming it held nothing it owed. Null
   * when there is no reported balance to start from.
   */
  reportedSupports: number | null;
  /**
   * headroom - reportedSupports when positive, else 0: how much less the
   * account really supports than the income-only figure says. That is exactly
   * how far the account was already in the hole before this check-in - money
   * that left it earlier, which the period-income figures cannot see. Advisory
   * only: nothing in the plan reads it.
   */
  reportedGap: number;
  belowReported: boolean;
}

export interface AccountBufferBreakdown {
  /** One row per account with income entered, in the order the accounts were given. */
  accounts: AccountBufferPlan[];
  /** Items with a part funded by no account, or by one with no income this check-in - shown so they can still be reassigned. */
  unassignedRecurringItemIds: string[];
  /** Every account's suggested buffer summed into `displayCurrency` - the plan's single protectedBuffer figure. */
  total: number;
  /**
   * Every flagged account's reportedGap summed into `displayCurrency` - what
   * the accounts really support falls short of their income projection by
   * this much. availableForFlexibleCategories() caps the plan by it; 0 when
   * no account is flagged, so a plan with no gap is unaffected.
   */
  reconciliationGap: number;
}

/**
 * The per-account view of the protected buffer: each account's own suggested
 * buffer (the same defaultProtectedBuffer() formula applied to that account's
 * income instead of the total) measured against the period's commitments it
 * funds - its subscriptions and recurring contributions, what already posted
 * or was paid included: the paycheck being planned is the whole period's, so
 * whatever left the account this period came out of it.
 *
 * Buffers are computed and summed in each account's own currency; only the
 * cross-account comparison (which account has the most room) and `total` go
 * through the display currency, the same way every other cross-currency sum in
 * the planner does.
 */
export function planAccountBuffers(
  accounts: AccountBufferAccount[],
  subscriptions: AccountBufferSubscription[],
  options: { bufferPercent: number; displayCurrency: string; rates: RateTable },
): AccountBufferBreakdown {
  const { bufferPercent, displayCurrency, rates } = options;
  const funded = accounts.filter((account) => account.income > 0);
  const fundedIds = new Set(funded.map((account) => account.accountId));

  const plans: AccountBufferPlan[] = funded.map((account) => {
    const own = subscriptions.filter((s) => s.accountId === account.accountId);
    const commitmentsTotal = round2(
      own.reduce((sum, s) => sum + convert(s.nativeAmount, s.currency, account.currency, rates), 0),
    );
    const suggestedBuffer = defaultProtectedBuffer(account.income, bufferPercent, account.bufferFloor);
    const remaining = round2(account.income - commitmentsTotal);
    const headroom = round2(remaining - suggestedBuffer);
    const reportedBalance = account.reportedBalance ?? null;
    const reportedSupports = reportedBalance === null ? null : round2(reportedBalance + headroom);
    const reportedGap = reportedSupports === null ? 0 : Math.max(0, round2(headroom - reportedSupports));
    return {
      accountId: account.accountId,
      name: account.name,
      currency: account.currency,
      income: account.income,
      commitmentsTotal,
      suggestedBuffer,
      remaining,
      headroom,
      shortfall: headroom < 0 ? round2(-headroom) : 0,
      belowBuffer: headroom < 0,
      suggestedAccountId: null,
      suggestedAccountName: null,
      recurringItemIds: [...new Set(own.map((s) => s.recurringItemId))],
      reportedBalance,
      reportedSupports,
      reportedGap,
      belowReported: reportedGap > 0,
    };
  });

  const displayHeadroom = new Map(
    plans.map((plan) => [plan.accountId, convert(plan.headroom, plan.currency, displayCurrency, rates)]),
  );
  for (const plan of plans) {
    if (!plan.belowBuffer) continue;
    const alternative = plans
      .filter((other) => other.accountId !== plan.accountId && (displayHeadroom.get(other.accountId) ?? 0) > 0)
      .sort((a, b) => (displayHeadroom.get(b.accountId) ?? 0) - (displayHeadroom.get(a.accountId) ?? 0))[0];
    if (!alternative) continue;
    plan.suggestedAccountId = alternative.accountId;
    plan.suggestedAccountName = alternative.name;
  }

  return {
    accounts: plans,
    unassignedRecurringItemIds: [
      ...new Set(
        subscriptions.filter((s) => !s.accountId || !fundedIds.has(s.accountId)).map((s) => s.recurringItemId),
      ),
    ],
    total: round2(
      plans.reduce(
        (sum, plan) => sum + convert(plan.suggestedBuffer, plan.currency, displayCurrency, rates),
        0,
      ),
    ),
    reconciliationGap: round2(
      plans
        .filter((plan) => plan.belowReported)
        .reduce((sum, plan) => sum + convert(plan.reportedGap, plan.currency, displayCurrency, rates), 0),
    ),
  };
}

export interface CoverShortfallSuggestion {
  /** The account with the reconciliation gap - the transfer's destination. */
  gapAccountId: string;
  /** The other account with the most headroom - the transfer's suggested source. */
  sourceAccountId: string;
  sourceAccountName: string;
  sourceCurrency: string;
  /**
   * What to draw from the source account, in its own currency: the gap and
   * the source's headroom compared in the display currency the same way
   * planAccountBuffers compares headroom across accounts, then converted
   * back and clamped to the source's own headroom so it can never recommend
   * pushing the source below its own buffer.
   */
  amount: number;
  gapCurrency: string;
  /** The same suggested figure in the gap account's own currency - the receiving leg's declared amount for a cross-currency transfer. */
  receivedAmount: number;
  /** False when the source account's headroom does not fully cover the gap - a partial suggestion, never a multi-account split. */
  fullyCovers: boolean;
}

/**
 * For an account flagged belowReported (see AccountBufferPlan.reportedGap),
 * which other account to draw from to close it: the account with the most
 * spare headroom, transferring min(gap, that headroom) - the same "most room
 * this period" comparison planAccountBuffers already makes for a buffer
 * breach (suggestedAccountId), applied to the reconciliation gap instead.
 *
 * An account itself flagged belowReported is never offered as a source: its
 * own headroom is the pre-correction, income-only figure, and this account's
 * gap already showed that figure overstates what it really has. Returns null
 * when the given account isn't flagged, or no eligible other account has any
 * spare headroom - the same "nothing safe to suggest" result either way.
 */
export function suggestCoverShortfall(
  gapAccountId: string,
  accounts: AccountBufferPlan[],
  options: { displayCurrency: string; rates: RateTable },
): CoverShortfallSuggestion | null {
  const { displayCurrency, rates } = options;
  const gapAccount = accounts.find((a) => a.accountId === gapAccountId);
  if (!gapAccount || !gapAccount.belowReported) return null;

  const gapDisplay = convert(gapAccount.reportedGap, gapAccount.currency, displayCurrency, rates);
  const candidates = accounts
    .filter((a) => a.accountId !== gapAccountId && !a.belowReported && a.headroom > 0)
    .map((a) => ({ account: a, headroomDisplay: convert(a.headroom, a.currency, displayCurrency, rates) }))
    .sort((a, b) => b.headroomDisplay - a.headroomDisplay);
  const source = candidates[0];
  if (!source) return null;

  const suggestedDisplay = Math.min(gapDisplay, source.headroomDisplay);
  return {
    gapAccountId,
    sourceAccountId: source.account.accountId,
    sourceAccountName: source.account.name,
    sourceCurrency: source.account.currency,
    amount: round2(
      Math.min(convert(suggestedDisplay, displayCurrency, source.account.currency, rates), source.account.headroom),
    ),
    gapCurrency: gapAccount.currency,
    receivedAmount: round2(convert(suggestedDisplay, displayCurrency, gapAccount.currency, rates)),
    fullyCovers: source.headroomDisplay >= gapDisplay,
  };
}

export interface GoalFundingGoal {
  goalId: string;
  /** What the goal needs set aside this period, in the display currency - its roadmap recommendedAmount. */
  amount: number;
  /**
   * The goal's Step 3 rows as the user has them (PaydayGoalFundingDraft), when
   * planning live: a held row counts against the pool at the user's figure
   * instead of the recommendation. Omitted server-side, where the
   * recommendations are a function of the draft alone.
   */
  funding?: PaydayGoalFundingDraft[];
}

/** An account a goal can draw on. Structurally a subset of AccountBufferPlan, so the buffer view's rows can be passed straight in. */
export interface GoalFundingAccount {
  accountId: string;
  name: string;
  currency: string;
  /** What the account has to spare after its commitments and its own buffer, in its own currency: AccountBufferPlan.headroom, less whatever earlier goals already claimed. */
  headroom: number;
}

export interface GoalFundingDraw {
  accountId: string;
  name: string;
  currency: string;
  /** The room this goal could draw on here when it was reached, in the account's own currency. */
  headroom: number;
  /** This account's proportion of the room across every account with any, 0..1 - the reason for its share of the goal. */
  share: number;
  /** In the account's own currency. Never more than `headroom`. */
  recommendedAmount: number;
}

export interface GoalFundingPlan {
  goalId: string;
  /** What the goal needed, in the display currency. */
  amount: number;
  /** One row per account with room to spare, in the order the accounts were given. */
  draws: GoalFundingDraw[];
  /** The draws summed into the display currency. */
  recommendedTotal: number;
  /** amount - recommendedTotal when the room across every account could not cover the goal; 0 otherwise. Display currency. */
  shortfall: number;
}

/**
 * Where to draw one goal's amount from: each account with positive headroom
 * (what is left after its commitments and its own buffer - see
 * planAccountBuffers) takes a share proportional to its headroom, never more
 * than that headroom. When every account's room together is less than the goal
 * needs, each account gives all it has and the rest is reported as `shortfall`
 * rather than quietly planned from money that is not there.
 *
 * Shares are compared in the display currency and each draw is then expressed
 * in its account's own currency, the same way the buffer view compares rooms
 * across accounts. The cent left over by rounding the shares lands on the
 * account with the most room, so same-currency draws sum exactly to `amount`.
 */
export function recommendGoalFunding(
  goal: GoalFundingGoal,
  accounts: GoalFundingAccount[],
  options: { displayCurrency: string; rates: RateTable },
): GoalFundingPlan {
  const { displayCurrency, rates } = options;
  const amount = Math.max(0, goal.amount);
  const room = accounts
    .filter((account) => account.headroom > 0)
    .map((account) => ({
      account,
      displayHeadroom: convert(account.headroom, account.currency, displayCurrency, rates),
    }));
  const totalRoom = room.reduce((sum, entry) => sum + entry.displayHeadroom, 0);
  const toDraw = (entry: (typeof room)[number], recommendedAmount: number): GoalFundingDraw => ({
    accountId: entry.account.accountId,
    name: entry.account.name,
    currency: entry.account.currency,
    headroom: entry.account.headroom,
    share: totalRoom > 0 ? entry.displayHeadroom / totalRoom : 0,
    recommendedAmount,
  });

  let draws: GoalFundingDraw[];
  if (amount <= 0 || totalRoom <= 0) {
    draws = room.map((entry) => toDraw(entry, 0));
  } else if (amount >= totalRoom) {
    draws = room.map((entry) => toDraw(entry, entry.account.headroom));
  } else {
    const residualIndex = room.reduce(
      (best, entry, index) => (entry.displayHeadroom > room[best].displayHeadroom ? index : best),
      0,
    );
    const displayDraws = room.map((entry) => round2((amount * entry.displayHeadroom) / totalRoom));
    const others = displayDraws.reduce((sum, value, index) => (index === residualIndex ? sum : sum + value), 0);
    displayDraws[residualIndex] = Math.min(round2(amount - others), room[residualIndex].displayHeadroom);
    draws = room.map((entry, index) =>
      toDraw(
        entry,
        Math.min(entry.account.headroom, round2(convert(displayDraws[index], displayCurrency, entry.account.currency, rates))),
      ),
    );
  }

  const recommendedTotal = round2(
    draws.reduce((sum, draw) => sum + convert(draw.recommendedAmount, draw.currency, displayCurrency, rates), 0),
  );
  return {
    goalId: goal.goalId,
    amount,
    draws,
    recommendedTotal,
    shortfall: Math.max(0, round2(amount - recommendedTotal)),
  };
}

/**
 * recommendGoalFunding() for every goal in a check-in, sharing one pool of
 * headroom. Modeling choice: goals are funded in the order given - the order
 * the draft lists them, which is the order Step 3 shows them (oldest goal
 * first, see listGoals) - and each goal's draw is taken out of the running
 * pool before the next goal is placed. So the first goal gets first claim on
 * every account's room and a later goal is recommended only what is still
 * unclaimed; two goals are never both pointed at the same headroom. What
 * comes out of the pool for a goal is what it will actually draw: the user's
 * held figure for a row they have edited (see GoalFundingGoal.funding), the
 * recommendation otherwise - so zeroing one goal's row frees that room for
 * the goals after it and raising it takes room from them, live. A goal's own
 * recommendation never depends on its own edits, only on the goals above it.
 *
 * Every account with room before any goal is placed keeps a row on every
 * goal, at 0 once earlier goals have used it up, so a later goal can still be
 * funded from it by hand.
 */
export function planGoalFunding(
  goals: GoalFundingGoal[],
  accounts: GoalFundingAccount[],
  options: { displayCurrency: string; rates: RateTable },
): GoalFundingPlan[] {
  const eligible = accounts.filter((account) => account.headroom > 0);
  const remaining = new Map(eligible.map((account) => [account.accountId, account.headroom]));
  return goals.map((goal) => {
    const plan = recommendGoalFunding(
      goal,
      eligible.map((account) => ({ ...account, headroom: remaining.get(account.accountId) ?? 0 })),
      options,
    );
    const drawByAccount = new Map(plan.draws.map((draw) => [draw.accountId, draw]));
    const heldByAccount = new Map(
      (goal.funding ?? []).filter((row) => row.held).map((row) => [row.accountId, row.plannedAmount]),
    );
    for (const draw of plan.draws) {
      const drawn = heldByAccount.get(draw.accountId) ?? draw.recommendedAmount;
      remaining.set(draw.accountId, Math.max(0, round2((remaining.get(draw.accountId) ?? 0) - drawn)));
    }
    return {
      ...plan,
      draws: eligible.map(
        (account) =>
          drawByAccount.get(account.accountId) ?? {
            accountId: account.accountId,
            name: account.name,
            currency: account.currency,
            headroom: 0,
            share: 0,
            recommendedAmount: 0,
          },
      ),
    };
  });
}

/** One account's row in a goal's Step 3 breakdown: the live recommendation next to what the plan will draw from it. */
export interface GoalFundingRow extends GoalFundingDraw {
  /** What the plan draws from this account, in its own currency: the user's held figure, else the recommendation. */
  plannedAmount: number;
  /** The figure is the user's own (see PaydayGoalFundingDraft.held) rather than the live recommendation. */
  held: boolean;
}

export interface ResolvedGoalFunding {
  goalId: string;
  /** One row per account with room, in the plan's order. */
  rows: GoalFundingRow[];
  /** The rows' planned amounts summed into the display currency - the goal's total this period. */
  total: number;
  /** recommendGoalFunding()'s figures for the same goal, for the card's explanation. */
  recommendedTotal: number;
  shortfall: number;
}

/**
 * The rows Step 3 shows for one goal: every account the recommendation gives a
 * row (an account with room to spare), each at the user's held figure when
 * there is one and at the live recommendation otherwise. A held figure for an
 * account with no room now is neither shown nor counted, so what is on screen
 * is exactly what confirming writes.
 */
export function resolveGoalFunding(
  plan: GoalFundingPlan,
  funding: PaydayGoalFundingDraft[],
  options: { displayCurrency: string; rates: RateTable },
): ResolvedGoalFunding {
  const heldByAccount = new Map(
    funding.filter((row) => row.held).map((row) => [row.accountId, row.plannedAmount]),
  );
  const rows = plan.draws.map((draw) => {
    const held = heldByAccount.get(draw.accountId);
    return { ...draw, plannedAmount: held ?? draw.recommendedAmount, held: held !== undefined };
  });
  return {
    goalId: plan.goalId,
    rows,
    total: round2(
      rows.reduce(
        (sum, row) => sum + convert(row.plannedAmount, row.currency, options.displayCurrency, options.rates),
        0,
      ),
    ),
    recommendedTotal: plan.recommendedTotal,
    shortfall: plan.shortfall,
  };
}
