import { z } from "zod";

import { DEFAULT_TRANSFER_TAX_DESCRIPTION, DEFAULT_TRANSFER_TAX_RATE } from "@/lib/transfer-tax";
import { MAX_INSTALLMENTS, equalInstallmentAmount } from "@/lib/afford";
import { CURRENCIES } from "@/lib/currency";
import { daysInMonth, fromISODate } from "@/lib/date";
import type { Locale } from "@/lib/i18n";
import { INSIGHT_SOURCES } from "@/lib/insights";
import { AMOUNT_MAX, parseAmountInput, round2, type ParsedAmount } from "@/lib/money";
import { oneOffIncomeIssue } from "@/lib/period-income";
import { semiMonthlyAnchorsCollide } from "@/lib/recurring";
import { yourShareIssue } from "@/lib/shared-expense";
import {
  ACCOUNT_TYPES,
  AFFORD_FREQUENCIES,
  CATEGORY_KINDS,
  RECURRING_FREQUENCIES,
  RECURRING_KINDS,
} from "@/lib/labels";

const currency = z.enum(CURRENCIES);

const isoDate = z
  .string()
  .trim()
  .min(1, "Pick a date")
  .transform((value, ctx) => {
    const parsed = fromISODate(value);
    if (!parsed) {
      ctx.addIssue({ code: "custom", message: "Enter a valid date" });
      return z.NEVER;
    }
    return parsed;
  });

const optionalIsoDate = z
  .string()
  .trim()
  .transform((value, ctx) => {
    if (!value) return null;
    const parsed = fromISODate(value);
    if (!parsed) {
      ctx.addIssue({ code: "custom", message: "Enter a valid date" });
      return z.NEVER;
    }
    return parsed;
  });

function amountIssue(reason: Exclude<ParsedAmount, { ok: true }>["reason"]): string {
  if (reason === "too_many_decimals") return "Use at most 2 decimal places";
  if (reason === "too_large") return "That amount is too large";
  if (reason === "empty") return "Enter an amount";
  return "Enter a valid amount";
}

/**
 * Amounts arrive as typed text (see parseAmountInput for what is accepted) and
 * are validated only after that normalization, so "12,50" from an iPhone's
 * Spanish decimal keypad is 12.50 rather than 1250 or an error.
 */
const positiveAmount = z
  .string()
  .trim()
  .min(1, "Enter an amount")
  .transform((value, ctx) => {
    const parsed = parseAmountInput(value);
    if (!parsed.ok) {
      ctx.addIssue({ code: "custom", message: amountIssue(parsed.reason) });
      return z.NEVER;
    }
    if (parsed.amount <= 0) {
      ctx.addIssue({ code: "custom", message: "Enter an amount greater than 0" });
      return z.NEVER;
    }
    return parsed.amount;
  });

/** An optional amount: empty is null, anything typed must be greater than 0. */
const positiveAmountOrEmpty = z
  .string()
  .trim()
  .optional()
  .transform((value, ctx) => {
    if (!value) return null;
    const parsed = parseAmountInput(value);
    if (!parsed.ok) {
      ctx.addIssue({ code: "custom", message: amountIssue(parsed.reason) });
      return z.NEVER;
    }
    if (parsed.amount <= 0) {
      ctx.addIssue({ code: "custom", message: "Enter an amount greater than 0" });
      return z.NEVER;
    }
    return parsed.amount;
  });

/** Zero allowed; an empty field is null so callers can treat it as "clear". */
const nonNegativeAmountOrEmpty = z
  .string()
  .trim()
  .transform((value, ctx) => {
    if (value === "") return null;
    const parsed = parseAmountInput(value);
    if (!parsed.ok) {
      ctx.addIssue({ code: "custom", message: amountIssue(parsed.reason) });
      return z.NEVER;
    }
    if (parsed.amount < 0) {
      ctx.addIssue({ code: "custom", message: "Enter 0 or more" });
      return z.NEVER;
    }
    return parsed.amount;
  });

const optionalText = z
  .string()
  .trim()
  .max(500, "Keep notes under 500 characters")
  .transform((value) => (value === "" ? null : value));

const optionalId = z
  .string()
  .trim()
  .transform((value) => (value === "" || value === "none" ? null : value));

export const pinSchema = z
  .string()
  .trim()
  .regex(/^\d{4,6}$/, "Use 4 to 6 digits");

const HEX_COLOR_MESSAGE = "Pick a color";

/**
 * The category form. Kind is validated here and gated on usage in the data
 * layer (updateCategory refuses a kind change while transactions are filed
 * under the category). Colors are the six-digit hex the color input emits.
 */
export const categorySchema = z.object({
  id: z.string().trim().optional(),
  name: z.string().trim().min(1, "Name the category").max(40, "Keep the name under 40 characters"),
  kind: z.enum(CATEGORY_KINDS),
  color: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^#[0-9a-f]{6}$/, HEX_COLOR_MESSAGE),
});

/** The reassignment step: the category being removed and where its rows go. */
export const reassignCategorySchema = z.object({
  id: z.string().trim().min(1),
  moveToId: z
    .string()
    .trim()
    .optional()
    .transform((value, ctx) => {
      // Absent (nothing picked), "" and "none" all mean the same to the user.
      if (!value || value === "none") {
        ctx.addIssue({ code: "custom", message: "Pick a category to move them to" });
        return z.NEVER;
      }
      return value;
    }),
});

export const changePinSchema = z
  .object({
    currentPin: pinSchema,
    pin: pinSchema,
    confirm: z.string().trim(),
  })
  .refine((value) => value.pin === value.confirm, {
    message: "Both entries must match",
    path: ["confirm"],
  });

export const recoverPinSchema = z
  .object({
    secret: z.string().min(1, "Enter the recovery secret"),
    pin: pinSchema,
    confirm: z.string().trim(),
  })
  .refine((value) => value.pin === value.confirm, {
    message: "Both entries must match",
    path: ["confirm"],
  });

export const openingBalanceSchema = z.object({
  accountId: z.string().trim().min(1, "Pick an account"),
  amount: positiveAmount,
  date: isoDate,
});

export const accountSchema = z.object({
  id: z.string().trim().optional(),
  name: z.string().trim().min(1, "Name the account").max(60),
  currency,
  type: z.enum(ACCOUNT_TYPES),
  /**
   * The bank's weekly transfer tax (src/lib/transfer-tax.ts), carried as a
   * hidden "true"/"false" field like the transaction form's switches;
   * absent (a form that never offered it) leaves the setting as it is.
   */
  transferTaxEnabled: z
    .string()
    .trim()
    .optional()
    .transform((value) => (value === undefined ? undefined : value === "true")),
  /** Percent, e.g. 0.20. Blank reads as the default. */
  transferTaxRate: z
    .string()
    .trim()
    .optional()
    .transform((value, ctx) => {
      if (value === undefined) return undefined;
      if (value === "") return DEFAULT_TRANSFER_TAX_RATE;
      const rate = Number(value.replace(",", "."));
      if (!Number.isFinite(rate) || rate <= 0 || rate > 10) {
        ctx.addIssue({ code: "custom", message: "Enter a rate between 0 and 10%" });
        return z.NEVER;
      }
      return Math.round(rate * 10000) / 10000;
    }),
  transferTaxCategoryId: z
    .string()
    .trim()
    .optional()
    .transform((value) => (value === undefined ? undefined : value === "" || value === "none" ? null : value)),
  /** Blank reads as the default description. */
  transferTaxDescription: z
    .string()
    .trim()
    .max(80, "Keep the description under 80 characters")
    .optional()
    .transform((value) => (value === undefined ? undefined : value === "" ? DEFAULT_TRANSFER_TAX_DESCRIPTION : value)),
});

export const transactionSchema = z
  .object({
    id: z.string().trim().optional(),
    date: isoDate,
    amount: positiveAmount,
    currency,
    type: z.enum(["EXPENSE", "INCOME", "EXTERNAL_TRANSFER"]),
    accountId: z.string().trim().min(1, "Pick an account"),
    categoryId: optionalId,
    note: optionalText,
    /** OUT/IN direction for an EXTERNAL_TRANSFER row - no paired leg, so this
     *  is the only place the direction is recorded. Absent/empty for every
     *  other type; normalized to null below regardless of what was
     *  submitted, so a stale value left over from switching the type field
     *  back to EXPENSE/INCOME in the form never survives into the database. */
    transferDirection: z
      .string()
      .trim()
      .optional()
      .transform((value) => (value === "OUT" || value === "IN" ? value : null)),
    /**
     * The "This was a shared expense" switch, carried as a hidden field the
     * way the goal form carries isDebt. Only read for an EXPENSE: "true" or
     * "false" is the user's answer, and decides whether a blank `yourShare`
     * is "not shared" or "forgot to fill it in". Absent means the form never
     * offered the switch (canBeSharedExpense said no for the row being
     * edited), and the row's share - which only a direct database edit could
     * have put there - is left exactly as it is rather than cleared by an
     * edit that had nothing to do with it.
     */
    isShared: z
      .string()
      .trim()
      .optional()
      .transform((value) => (value === undefined ? undefined : value === "true")),
    /**
     * EXPENSE only - the user's own part of the amount (see
     * src/lib/shared-expense.ts). Null everywhere else; undefined when the
     * switch was absent, which Prisma reads as "leave the column untouched".
     */
    yourShare: positiveAmountOrEmpty,
    /**
     * The "One-off income" switch, carried as a hidden field like isShared.
     * "true" or "false" is the user's answer; absent means the form never
     * offered the switch (a paycheck, a posted recurring row), and the row's
     * flag is left exactly as it is. Only INCOME can carry it: see the
     * transform below.
     */
    isOneOffIncome: z
      .string()
      .trim()
      .optional()
      .transform((value) => (value === undefined ? undefined : value === "true")),
    /**
     * The "Taxed transfer" switch (Transaction.isTaxedTransfer,
     * src/lib/transfer-tax.ts), a hidden field like isOneOffIncome, offered
     * only on an account with the weekly transfer tax on. Absent leaves the
     * stored flag as it is. Only money leaving the account can carry it: see
     * the transform below.
     */
    isTaxedTransfer: z
      .string()
      .trim()
      .optional()
      .transform((value) => (value === undefined ? undefined : value === "true")),
    /** INCOME only - the shared expense this deposit pays back. Null everywhere else. */
    reimbursesTransactionId: z
      .string()
      .trim()
      .optional()
      .transform((value) => (!value || value === "none" ? null : value)),
  })
  .transform((value, ctx) => {
    const { isShared, ...row } = value;
    if (row.type === "EXTERNAL_TRANSFER") {
      if (row.transferDirection === null) {
        ctx.addIssue({
          code: "custom",
          message: "Pick a direction",
          path: ["transferDirection"],
        });
        return z.NEVER;
      }
      return {
        ...row,
        categoryId: null,
        yourShare: null,
        reimbursesTransactionId: null,
        isOneOffIncome: false,
        // Money coming in is never taxed; going out keeps the answer.
        isTaxedTransfer: row.transferDirection === "OUT" ? row.isTaxedTransfer : false,
      };
    }
    if (row.type === "INCOME") {
      // A deposit linked to a shared expense is already left out of income
      // averages by its link, so linking one clears the flag rather than
      // keeping a stale "true" the switch (hidden while linked) cannot undo.
      return {
        ...row,
        transferDirection: null,
        yourShare: null,
        isOneOffIncome: row.reimbursesTransactionId !== null ? false : row.isOneOffIncome,
        isTaxedTransfer: false,
      };
    }
    // EXPENSE. With the switch off, whatever is left in the share field is
    // discarded so the row is an ordinary expense; with it on, the share must
    // be there and fit inside the amount; with no switch at all, the share is
    // not this form's to change. A stale reimbursement pick from a type
    // switched back from INCOME never survives either.
    if (isShared === undefined) {
      return { ...row, transferDirection: null, yourShare: undefined, reimbursesTransactionId: null, isOneOffIncome: false };
    }
    if (!isShared) {
      return { ...row, transferDirection: null, yourShare: null, reimbursesTransactionId: null, isOneOffIncome: false };
    }
    if (row.yourShare === null) {
      ctx.addIssue({ code: "custom", message: "Enter your share", path: ["yourShare"] });
      return z.NEVER;
    }
    const shareIssue = yourShareIssue(row.amount, row.yourShare);
    if (shareIssue) {
      ctx.addIssue({ code: "custom", message: shareIssue, path: ["yourShare"] });
      return z.NEVER;
    }
    return { ...row, transferDirection: null, reimbursesTransactionId: null, isOneOffIncome: false };
  });

export const transferSchema = z
  .object({
    transferId: z.string().trim().optional(),
    date: isoDate,
    amount: positiveAmount,
    currency,
    fromAccountId: z.string().trim().min(1, "Pick a source account"),
    toAccountId: z.string().trim().min(1, "Pick a destination account"),
    note: optionalText,
    /**
     * Cross-currency only: what the receiving account was actually credited,
     * in its own currency. Blank keeps both legs at the entered amount (see
     * transferLegs in src/lib/transactions.ts).
     */
    receivedAmount: positiveAmountOrEmpty,
  })
  .refine((value) => value.fromAccountId !== value.toAccountId, {
    message: "Pick two different accounts",
    path: ["toAccountId"],
  });

export const budgetSchema = z.object({
  year: z.coerce.number().int().min(2000).max(2100),
  month: z.coerce.number().int().min(1).max(12),
  period: z.enum(["A", "B"]),
  categoryId: optionalId,
  amount: nonNegativeAmountOrEmpty,
  currency,
});

/**
 * Automatic posting (src/lib/recurring-posting.ts) needs an account for every
 * item and a goal for a contribution, so the form refuses to save without
 * them - an item that saved fine but never posted would be the worst outcome.
 * The goal field is not rendered for a subscription, so it may be absent from
 * the FormData entirely and is normalized to null regardless of what was
 * submitted (a stale pick from switching Kind back never survives).
 */
const REMAINING_OCCURRENCES_MESSAGE = `Leave payments left blank, or use between 1 and ${MAX_INSTALLMENTS}`;
const SECOND_ANCHOR_DAY_REQUIRED_MESSAGE = "Pick the second due day";
const SECOND_ANCHOR_DAY_RANGE_MESSAGE = "Use a day from 1 to 31";
export const SECOND_ANCHOR_DAY_DISTINCT_MESSAGE = "Pick two different days";
export const SECOND_ANCHOR_DAYS_COLLIDE_MESSAGE =
  "These two days can land on the same date in some months, so a charge would be skipped - pick two other days";

export const recurringSchema = z
  .object({
    id: z.string().trim().optional(),
    /** RecurringItem.updatedAt as the edit form saw it, so saveRecurringAction can refuse a stale write. */
    updatedAt: z
      .string()
      .trim()
      .optional()
      .transform((value) => {
        if (!value) return null;
        const parsed = new Date(value);
        return Number.isNaN(parsed.getTime()) ? null : parsed;
      }),
    /**
     * The item's nextDate as the edit form was rendered with it, so the
     * transform below can tell an edit that re-picked the due date from one
     * that left it alone. Absent on a new item; unparseable is treated as
     * absent, which falls back to re-anchoring (the pre-existing behaviour).
     */
    originalNextDate: z
      .string()
      .trim()
      .optional()
      .transform((value) => (value ? fromISODate(value) : null)),
    /**
     * The day of the month a new item is really due on, when that is not the
     * day of the date typed - a month-end series the import review pre-fills
     * with Feb 28 is due on the 31st. Honoured only while it explains the
     * date (the anchor, clamped to that month's length, is the date's day);
     * a date the user changed, or a value outside 1-31, is ignored, and the
     * date's own day anchors the item as it always did.
     */
    anchorDay: z
      .string()
      .trim()
      .optional()
      .transform((value) => {
        if (!value) return null;
        const day = Number(value);
        return Number.isInteger(day) && day >= 1 && day <= 31 ? day : null;
      }),
    name: z.string().trim().min(1, "Name the item").max(80),
    amount: positiveAmount,
    currency,
    frequency: z.enum(RECURRING_FREQUENCIES),
    kind: z.enum(RECURRING_KINDS),
    nextDate: isoDate,
    categoryId: optionalId,
    accountId: optionalId,
    goalId: z
      .string()
      .trim()
      .optional()
      .transform((value) => (!value || value === "none" ? null : value)),
    note: optionalText,
    /**
     * RecurringItem.remainingOccurrences as typed into the form: blank is an
     * open-ended item (null, what every item is unless told otherwise); a
     * number is how many occurrences are still owed counting the one due at
     * nextDate - the same meaning confirmAffordPurchase gives it, and the same
     * cap, so an installment plan entered by hand before Afford existed can be
     * retrofitted with its real countdown without recreating it.
     */
    remainingOccurrences: z
      .string()
      .trim()
      .optional()
      .transform((value, ctx) => {
        if (!value) return null;
        const count = Number(value);
        if (!Number.isInteger(count) || count < 1 || count > MAX_INSTALLMENTS) {
          ctx.addIssue({ code: "custom", message: REMAINING_OCCURRENCES_MESSAGE });
          return z.NEVER;
        }
        return count;
      }),
    active: z
      .string()
      .trim()
      .optional()
      .transform((value) => value === "on" || value === "true"),
    /**
     * The "Taxed transfer" switch (RecurringItem.isTaxedTransfer), offered on
     * a Payment whose account has the weekly transfer tax on. Absent leaves
     * the stored flag as it is; a contribution never carries it.
     */
    isTaxedTransfer: z
      .string()
      .trim()
      .optional()
      .transform((value) => (value === undefined ? undefined : value === "true")),
    /**
     * RecurringItem.secondAnchorDay - only meaningful (and required) when
     * frequency is SEMI_MONTHLY, the item's other due day each month. Unlike
     * anchorDay it is never derived from a date field: the form collects it
     * directly as a plain day-of-month, so an edit that leaves it alone
     * resubmits the same stored value rather than needing a re-anchor guard.
     */
    secondAnchorDay: z
      .string()
      .trim()
      .optional()
      .transform((value, ctx) => {
        if (!value) return null;
        const day = Number(value);
        if (!Number.isInteger(day) || day < 1 || day > 31) {
          ctx.addIssue({ code: "custom", message: SECOND_ANCHOR_DAY_RANGE_MESSAGE });
          return z.NEVER;
        }
        return day;
      }),
  })
  .transform(({ originalNextDate, anchorDay: hintedAnchorDay, ...value }, ctx) => {
    if (value.accountId === null) {
      ctx.addIssue({ code: "custom", message: "Pick an account", path: ["accountId"] });
      return z.NEVER;
    }
    // The due date the user picks is also the item's anchor day: posting
    // advances nextDate but never rewrites anchorDay, so only an explicit
    // pick here can re-anchor an item. A new item always gets one (as does
    // confirmAffordPurchase for an installment plan), and an edit gets one
    // only when the date actually changed. An edit that leaves the date alone
    // leaves the anchor alone too - the form prefills the *next* occurrence,
    // which for an item due on the 31st is the 28th all through February, and
    // re-anchoring on every save would quietly move the bill to the 28th for
    // good the first time its amount was edited in a short month. Undefined
    // is skipped by the update, so the stored value survives untouched.
    const dateUnchanged =
      Boolean(value.id) &&
      originalNextDate !== null &&
      originalNextDate.getTime() === value.nextDate.getTime();
    const typedDay = value.nextDate.getUTCDate();
    const hintFits =
      hintedAnchorDay !== null &&
      Math.min(hintedAnchorDay, daysInMonth(value.nextDate.getUTCFullYear(), value.nextDate.getUTCMonth() + 1)) === typedDay;
    const anchorDay = dateUnchanged ? undefined : hintFits ? hintedAnchorDay : typedDay;
    // Required only for SEMI_MONTHLY, and dropped for every other frequency
    // regardless of what was submitted - the same "a stale value left over
    // from switching Kind back never survives" rule goalId already follows.
    // Checked against the *typed* due date's own day (not `anchorDay`, which
    // may be undefined on an unchanged edit) since that's always available
    // and is exactly what the second day would otherwise collide with.
    let secondAnchorDay: number | null = null;
    if (value.frequency === "SEMI_MONTHLY") {
      if (value.secondAnchorDay === null) {
        ctx.addIssue({ code: "custom", message: SECOND_ANCHOR_DAY_REQUIRED_MESSAGE, path: ["secondAnchorDay"] });
        return z.NEVER;
      }
      if (value.secondAnchorDay === value.nextDate.getUTCDate()) {
        ctx.addIssue({ code: "custom", message: SECOND_ANCHOR_DAY_DISTINCT_MESSAGE, path: ["secondAnchorDay"] });
        return z.NEVER;
      }
      // Judged on the anchor the item will be stored with. An edit that
      // leaves the date alone has none here (the stored one stays), so an
      // existing pair is never refused just for being saved again.
      if (anchorDay !== undefined && semiMonthlyAnchorsCollide(anchorDay, value.secondAnchorDay)) {
        ctx.addIssue({ code: "custom", message: SECOND_ANCHOR_DAYS_COLLIDE_MESSAGE, path: ["secondAnchorDay"] });
        return z.NEVER;
      }
      secondAnchorDay = value.secondAnchorDay;
    }
    if (value.kind === "CONTRIBUTION") {
      if (value.goalId === null) {
        ctx.addIssue({ code: "custom", message: "Pick a goal", path: ["goalId"] });
        return z.NEVER;
      }
      return { ...value, anchorDay, secondAnchorDay, accountId: value.accountId, goalId: value.goalId, isTaxedTransfer: false };
    }
    return { ...value, anchorDay, secondAnchorDay, accountId: value.accountId, goalId: null };
  });

/**
 * D46: the Recurring form's choice for the occurrences before today when the
 * due date typed is behind it - "paid" (the default, Afford's rule: they were
 * paid already and are not posted) or "post" (the explicit choice to post
 * them, for when they are not in the ledger). Read beside recurringSchema.
 */
export function pastOccurrencesFrom(formData: FormData): "paid" | "post" {
  return formData.get("pastOccurrences") === "post" ? "post" : "paid";
}

export const goalSchema = z.object({
  id: z.string().trim().optional(),
  name: z.string().trim().min(1, "Name the goal").max(80),
  targetAmount: positiveAmount,
  currency,
  targetDate: optionalIsoDate,
  /** Goal.isDebt - the form's toggle; absent means not a debt, like the recurring form's `active`. */
  isDebt: z
    .string()
    .trim()
    .optional()
    .transform((value) => value === "on" || value === "true"),
});

/**
 * Absent (nothing rendered), "" (nothing picked) and "none" all mean the same
 * thing to the user, so they get the same message.
 */
const requiredAccountId = z
  .string()
  .trim()
  .optional()
  .transform((value, ctx) => {
    if (!value || value === "none") {
      ctx.addIssue({ code: "custom", message: "Pick an account" });
      return z.NEVER;
    }
    return value;
  });

/**
 * A contribution moves money out of an account (see logManualContribution), so
 * the account is required the same way the transaction form requires one; the
 * server action then checks it still exists and is active.
 */
export const contributionSchema = z.object({
  goalId: z.string().trim().min(1),
  accountId: requiredAccountId,
  amount: positiveAmount,
  date: isoDate,
  note: optionalText,
});

/** One auto-posted contribution's corrected amount, in the goal's currency. */
export const recurringContributionEditSchema = z.object({
  id: z.string().trim().min(1),
  amount: positiveAmount,
});

/**
 * A hand-logged contribution's corrected amount, date, and source account -
 * the manual counterpart to recurringContributionEditSchema. The account is
 * required the same way contributionSchema requires one; the server action
 * checks it still exists (an edit accepts one since archived, unlike a new
 * contribution - see checkReferences).
 */
export const manualContributionEditSchema = z.object({
  id: z.string().trim().min(1),
  amount: positiveAmount,
  date: isoDate,
  accountId: requiredAccountId,
});

export const settingsSchema = z.object({
  displayCurrency: currency,
});

/** Just the account link of an existing recurring item - Step 3's per-account reassignment, which edits the same RecurringItem.accountId the Recurring page's form does. */
export const recurringAccountSchema = z.object({
  id: z.string().trim().min(1),
  accountId: z.string().trim().min(1, "Pick an account"),
});

/**
 * A recurring-pattern suggestion's identity (see SuggestionRef in
 * src/lib/data/recurring-suggestions.ts): the only thing the Recurring
 * page's Add/Dismiss buttons send. Everything the item is created from is
 * re-derived on the server.
 */
export const suggestionRefSchema = z.object({
  accountId: z.string().trim().min(1),
  merchantKey: z.string().trim().min(1),
});

/**
 * An Inbox insight's identity (see InsightRef in src/lib/insights.ts): the
 * only thing its Dismiss button sends. The source must be a registered
 * detector; the key is whatever identity that detector gave the insight.
 */
export const insightRefSchema = z.object({
  source: z.enum(INSIGHT_SOURCES),
  key: z.string().trim().min(1),
});

/**
 * A money figure inside the payday payload. Unlike the form schemas above these
 * arrive as JSON numbers, so they need the bounds the text parser applies:
 * anything past a Decimal(14,2) column fails inside the write transaction as a
 * raw overflow, and a third decimal place would be summed at full precision but
 * stored rounded, leaving the totals and the rows that make them up disagreeing.
 */
const planAmount = z
  .number()
  .finite()
  .min(0)
  .max(AMOUNT_MAX)
  .transform(round2);

/** The same, for a reported balance, which may legitimately be negative. */
const signedPlanAmount = z
  .number()
  .finite()
  .min(-AMOUNT_MAX)
  .max(AMOUNT_MAX)
  .transform(round2);

/**
 * Keeps one entry per id, the last one winning, which is what the Budget write
 * did anyway. A repeated id would otherwise be summed twice into the plan
 * totals and write two allocation rows for one category.
 */
function dedupeBy<T>(key: (entry: T) => string) {
  return (entries: T[]): T[] => {
    const byKey = new Map<string, T>();
    for (const entry of entries) byKey.set(key(entry), entry);
    return [...byKey.values()];
  };
}

const plannedCategories = z
  .array(
    z.object({
      categoryId: z.string().trim().min(1),
      plannedAmount: planAmount,
    }),
  )
  .transform(dedupeBy((entry) => entry.categoryId));

export const paydayConfirmSchema = z.object({
  year: z.coerce.number().int().min(2000).max(2100),
  month: z.coerce.number().int().min(1).max(12),
  period: z.enum(["A", "B"]),
  accounts: z
    .array(
      z.object({
        accountId: z.string().trim().min(1),
        reportedBalance: signedPlanAmount,
        incomeEntered: planAmount,
        // The part of incomeEntered that is one-off (a bonus): still the
        // period's income, left out of the income estimate
        // (src/lib/period-income.ts). Absent reads as none.
        oneOffIncome: planAmount.optional(),
        incomeNote: z.string().max(200).nullable(),
      }).superRefine((entry, ctx) => {
        const issue = oneOffIncomeIssue(entry.incomeEntered, entry.oneOffIncome ?? 0);
        if (issue) ctx.addIssue({ code: "custom", message: issue, path: ["oneOffIncome"] });
      }),
    )
    .min(1, "Add at least one active account")
    .transform(dedupeBy((entry) => entry.accountId)),
  goals: z
    .array(
      z.object({
        goalId: z.string().trim().min(1),
        // One row per account the goal draws from, each amount in that
        // account's own currency - see PaydayGoalFundingDraft. The goal's
        // total is their sum; it is never sent on its own.
        funding: z
          .array(
            z.object({
              accountId: z.string().trim().min(1),
              plannedAmount: planAmount,
            }),
          )
          .transform(dedupeBy((entry) => entry.accountId)),
      }),
    )
    .transform(dedupeBy((entry) => entry.goalId)),
  essentialCategories: plannedCategories,
  flexibleCategories: plannedCategories,
  includedCarryover: signedPlanAmount,
  acknowledgedDeficit: z.boolean(),
  acknowledgedZeroBuffer: z.boolean(),
  // The confirmed check-in the wizard was opened on (PaydayCheckinDraft
  // .checkinVersion), null for a fresh one: confirm refuses when the stored
  // check-in is another. The wizard always sends it; absent skips the check.
  checkinVersion: z.string().max(40).nullable().optional(),
  // The deposits Step 2 listed (PaydayCheckinDraft.depositsVersion): confirm
  // refuses when they changed since (S2). Absent skips the check.
  depositsVersion: z.string().max(64).optional(),
  // Step 3's carryover switch (PaydayCheckinDraft.carryoverIncluded): taken
  // even when it stands at 0 (S5). Absent: taken when includedCarryover > 0.
  carryoverIncluded: z.boolean().optional(),
});

const INSTALLMENT_COUNT_MESSAGE = `Use between 1 and ${MAX_INSTALLMENTS} installments`;

/**
 * The Afford calculator's payload. Sent as JSON, like the payday plan. Only
 * the price and the number of installments travel: the server derives the
 * one equal installment amount itself (equalInstallmentAmount), so the amount
 * the checks run on and the amount the RecurringItem records are the same
 * number by construction. `acknowledged` only matters to the confirm action,
 * which refuses a non-viable plan without it. `pastInstallments` is the
 * Recurring form's choice for a first date behind today (pastOccurrencesFrom):
 * "paid" (the default) counts the payments dated before today as already
 * paid, "post" records them for posting to charge.
 */
/**
 * What the Recurring form sends for the large-subscription room check - the
 * same field parsers as recurringSchema (positiveAmount, isoDate), so an
 * amount the save would refuse is refused here too rather than projected.
 */
export const subscriptionRoomSchema = z.object({
  kind: z.enum(RECURRING_KINDS),
  amount: positiveAmount,
  currency,
  frequency: z.enum(RECURRING_FREQUENCIES),
  nextDate: isoDate,
  excludeItemId: z.string().trim().optional(),
});

export const affordInputSchema = z
  .object({
    name: z.string().trim().min(1, "Name the purchase").max(80),
    totalAmount: z
      .number()
      .finite()
      .gt(0, "Enter a price greater than 0")
      .max(AMOUNT_MAX, "That amount is too large")
      .transform(round2),
    installments: z
      .number()
      .int(INSTALLMENT_COUNT_MESSAGE)
      .min(1, INSTALLMENT_COUNT_MESSAGE)
      .max(MAX_INSTALLMENTS, INSTALLMENT_COUNT_MESSAGE),
    currency,
    // AFFORD_FREQUENCIES, not the full RECURRING_FREQUENCIES: Afford's own
    // picker never offers SEMI_MONTHLY (installmentDates/advanceDate here
    // have no second-anchor concept - see AFFORD_FREQUENCIES in
    // src/lib/labels.ts), so a request naming it is refused here rather than
    // silently recording a plan with no second anchor.
    frequency: z.enum(AFFORD_FREQUENCIES),
    firstDate: isoDate,
    accountId: z.string().trim().min(1, "Pick an account"),
    acknowledged: z.boolean().default(false),
    pastInstallments: z.enum(["paid", "post"]).default("paid"),
  })
  // A recurring item cannot post a zero, so a price that rounds to nothing
  // per installment is refused here rather than recorded as a 0 subscription.
  .refine((value) => equalInstallmentAmount(value.totalAmount, value.installments) > 0, {
    message: "That price is too small to split into that many installments",
    path: ["installments"],
  });

export const planningPreferencesSchema = z.object({
  bufferPercent: z.coerce.number().int().min(0).max(100),
  bufferFloorAmount: nonNegativeAmountOrEmpty.transform((value, ctx) => {
    if (value === null) {
      ctx.addIssue({ code: "custom", message: "Enter 0 or more" });
      return z.NEVER;
    }
    return value;
  }),
  bufferFloorCurrency: currency,
  carryoverIncludedByDefault: z
    .string()
    .trim()
    .optional()
    .transform((value) => value === "on" || value === "true"),
  /** Settings.incomeHistoryStartDate: blank clears it (no boundary), like a goal's target date. */
  incomeHistoryStartDate: optionalIsoDate,
});

const rawDescriptionText = z
  .string()
  .trim()
  .min(1, "Add a description")
  .max(200, "Keep the description under 200 characters");

export const stagedEditSchema = z.object({
  id: z.string().trim().min(1),
  date: isoDate,
  amount: positiveAmount,
  currency,
  rawDescription: rawDescriptionText,
  accountId: optionalId,
  categoryId: optionalId,
});

export const stagedApproveSchema = z.object({
  id: z.string().trim().min(1),
  date: isoDate,
  amount: positiveAmount,
  currency,
  rawDescription: rawDescriptionText,
  accountId: z.string().trim().min(1, "Pick an account before approving"),
  categoryId: optionalId,
});

/** Turn a FormData into the plain object the schemas expect. */
/**
 * The transaction form's "Amount charged in <account currency>": what the
 * account really moved for an amount entered in another currency - the
 * bank's figure, stored as the amount with the entered one kept
 * (chargedInAccount in src/lib/account-money.ts). Read beside
 * transactionSchema, whose output is the row's own fields. Blank is null:
 * the entry is converted at the rate as before. Ignored when the currencies
 * agree.
 */
export function chargedAmountFrom(formData: FormData): { amount: number | null } | { error: string } {
  const parsed = positiveAmountOrEmpty.safeParse(String(formData.get("chargedAmount") ?? ""));
  return parsed.success ? { amount: parsed.data } : { error: parsed.error.issues[0]?.message ?? "Enter an amount greater than 0" };
}

/**
 * The transaction form's "This money is for an upcoming payment" lines
 * (src/lib/earmarks.ts): `earmarkOffered` says the form showed the section
 * (absent: the row's earmarks are not this form's to change), and each line
 * is an `earmarkKey` with its `earmarkAmount`, in the deposit's account's
 * currency. Each `earmarkRemovedKey` names a stored earmark the user removed
 * (a line taken out, its payment changed, the switch turned off): only those
 * are deleted, and a stored one the form neither sends nor removes is kept.
 * Whether each line fits the deposit and the occurrence is the writer's to
 * judge (checkEarmarks in src/lib/data/earmark-targets.ts).
 */
export function earmarkLinesFrom(
  formData: FormData,
):
  | { offered: false }
  | { offered: true; requests: { occurrenceKey: string; amount: number }[]; removed: string[] }
  | { error: string } {
  if (formData.get("earmarkOffered") !== "true") return { offered: false };
  const keys = formData.getAll("earmarkKey").map((value) => String(value).trim());
  const amounts = formData.getAll("earmarkAmount").map((value) => String(value));
  const requests: { occurrenceKey: string; amount: number }[] = [];
  for (const [index, key] of keys.entries()) {
    if (!key) return { error: "Pick an upcoming payment" };
    const parsed = parseAmountInput(amounts[index] ?? "");
    if (!parsed.ok) return { error: amountIssue(parsed.reason) };
    if (parsed.amount <= 0) return { error: "Enter an amount greater than 0" };
    requests.push({ occurrenceKey: key, amount: parsed.amount });
  }
  const removed = formData
    .getAll("earmarkRemovedKey")
    .map((value) => String(value).trim())
    .filter((key) => key !== "");
  return { offered: true, requests, removed };
}

export function formObject(formData: FormData): Record<string, string> {
  const entries: Record<string, string> = {};
  for (const [key, value] of formData.entries()) {
    if (typeof value === "string") entries[key] = value;
  }
  return entries;
}

const VALIDATION_MESSAGES_ES: Record<string, string> = {
  "Pick a date": "Elige una fecha",
  "Enter a valid date": "Ingresa una fecha válida",
  "Enter an amount": "Ingresa un monto",
  "Enter an amount greater than 0": "Ingresa un monto mayor que 0",
  "Enter a valid amount": "Ingresa un monto válido",
  "Use at most 2 decimal places": "Usa como máximo 2 decimales",
  "That amount is too large": "Ese monto es demasiado grande",
  "Keep notes under 500 characters": "Mantén las notas en menos de 500 caracteres",
  "Use 4 to 6 digits": "Usa de 4 a 6 dígitos",
  "Name the account": "Ponle nombre a la cuenta",
  "Pick an account": "Elige una cuenta",
  "Pick an upcoming payment": "Elige un pago próximo",
  "Pick a source account": "Elige una cuenta de origen",
  "Pick a destination account": "Elige una cuenta de destino",
  "Pick two different accounts": "Elige dos cuentas diferentes",
  "Enter 0 or more": "Ingresa 0 o más",
  "Name the item": "Ponle nombre al elemento",
  "Name the goal": "Ponle nombre a la meta",
  "Add a description": "Agrega una descripción",
  "Keep the description under 200 characters":
    "Mantén la descripción en menos de 200 caracteres",
  "Pick an account before approving": "Elige una cuenta antes de aprobar",
  "Add at least one active account": "Agrega al menos una cuenta activa",
  "Pick a direction": "Elige una dirección",
  "Pick a goal": "Elige una meta",
  "Name the category": "Ponle nombre a la categoría",
  "Keep the name under 40 characters": "Mantén el nombre en menos de 40 caracteres",
  "Pick a color": "Elige un color",
  "Pick a category to move them to": "Elige la categoría a la que moverlos",
  "Enter the recovery secret": "Ingresa el secreto de recuperación",
  "Both entries must match": "Ambas entradas deben coincidir",
  "Check the form and try again": "Revisa el formulario e intenta de nuevo",
  "Name the purchase": "Ponle nombre a la compra",
  "Enter a price greater than 0": "Ingresa un precio mayor que 0",
  "Use between 1 and 120 installments": "Usa entre 1 y 120 cuotas",
  "Leave payments left blank, or use between 1 and 120":
    "Deja los pagos restantes en blanco, o usa entre 1 y 120",
  "Pick the second due day": "Elige el segundo día de vencimiento",
  "Use a day from 1 to 31": "Usa un día del 1 al 31",
  "Pick two different days": "Elige dos días diferentes",
  "These two days can land on the same date in some months, so a charge would be skipped - pick two other days":
    "Estos dos días pueden caer en la misma fecha en algunos meses y se omitiría un cobro: elige otros dos días",
  "That price is too small to split into that many installments":
    "Ese precio es demasiado pequeño para dividirlo en tantas cuotas",
  "Enter your share": "Ingresa tu parte",
  "Your share cannot be more than the amount": "Tu parte no puede ser mayor que el monto",
  "The one-off part cannot be more than the income": "La parte única no puede ser mayor que el ingreso",
};

/** One of the schemas' messages in the UI's language - for a check an action runs outside a schema. */
export function localizeValidationMessage(message: string, locale: Locale = "en"): string {
  if (locale === "es") return VALIDATION_MESSAGES_ES[message] ?? message;
  return message;
}

export function firstError(error: z.ZodError, locale: Locale = "en"): string {
  return localizeValidationMessage(error.issues[0]?.message ?? "Check the form and try again", locale);
}
