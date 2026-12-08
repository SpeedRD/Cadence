"use server";

import {
  archiveAccount,
  correctStartingBalance,
  deleteAccountIfSafe,
  restoreAccount,
  setOpeningBalance,
  transferTaxData,
  updateAccount,
} from "@/lib/data/accounts";
import { today as todayInAppZone } from "@/lib/date";
import type { Prisma } from "@/generated/prisma/client";
import { getSettings, requireAuth } from "@/lib/auth";
import { getDictionary, isLocale } from "@/lib/i18n";
import { prisma } from "@/lib/prisma";
import { accountSchema, firstError, formObject, openingBalanceSchema } from "@/lib/validation";

import { done, fail, revalidateApp, type ActionState } from "./utils";

export async function saveAccountAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  await requireAuth();
  const settings = await getSettings();
  const locale = isLocale(settings.language) ? settings.language : "en";
  const t = getDictionary(locale).accounts;
  const parsed = accountSchema.safeParse(formObject(formData));
  if (!parsed.success) return fail(firstError(parsed.error, locale));

  const { id, ...values } = parsed.data;
  if (id) {
    // An account with transactions keeps its currency (updateAccount, R19).
    const updated = await updateAccount(id, values);
    if (!updated.ok) return fail(updated.reason === "currency_locked" ? t.currencyLocked : t.accountNoLongerExists);
  } else {
    const { transferTaxEnabled, transferTaxRate, transferTaxCategoryId, transferTaxDescription, ...plain } = values;
    await prisma.account.create({
      data: {
        ...plain,
        ...transferTaxData({ transferTaxEnabled, transferTaxRate, transferTaxCategoryId, transferTaxDescription }, false, todayInAppZone()),
      } as Prisma.AccountUncheckedCreateInput,
    });
  }

  revalidateApp();
  return done(id ? t.accountUpdated : t.accountAdded);
}

export async function archiveAccountAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  await requireAuth();
  const settings = await getSettings();
  const locale = isLocale(settings.language) ? settings.language : "en";
  const t = getDictionary(locale).accounts;
  const id = String(formData.get("id") ?? "").trim();
  if (!id) return fail(t.accountNoLongerExists);

  await archiveAccount(id);

  revalidateApp();
  return done(t.accountArchived);
}

export async function restoreAccountAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  await requireAuth();
  const settings = await getSettings();
  const locale = isLocale(settings.language) ? settings.language : "en";
  const t = getDictionary(locale).accounts;
  const id = String(formData.get("id") ?? "").trim();
  if (!id) return fail(t.accountNoLongerExists);

  await restoreAccount(id);

  revalidateApp();
  return done(t.accountRestored);
}

export async function setOpeningBalanceAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  await requireAuth();
  const settings = await getSettings();
  const locale = isLocale(settings.language) ? settings.language : "en";
  const t = getDictionary(locale).accounts;
  const parsed = openingBalanceSchema.safeParse(formObject(formData));
  if (!parsed.success) return fail(firstError(parsed.error, locale));

  const result = await setOpeningBalance(
    parsed.data.accountId,
    parsed.data.amount,
    parsed.data.date,
  );
  if (!result.ok) return fail(t.openingBalanceBlocked);

  revalidateApp();
  return done(t.openingBalanceSaved);
}

/**
 * The guided path for an account whose opening balance is locked by history:
 * records the starting amount as an incoming external transfer (see
 * correctStartingBalance). Same form shape as the opening balance.
 */
export async function correctStartingBalanceAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  await requireAuth();
  const settings = await getSettings();
  const locale = isLocale(settings.language) ? settings.language : "en";
  const t = getDictionary(locale).accounts;
  const parsed = openingBalanceSchema.safeParse(formObject(formData));
  if (!parsed.success) return fail(firstError(parsed.error, locale));

  const result = await correctStartingBalance(
    parsed.data.accountId,
    parsed.data.amount,
    parsed.data.date,
    t.startingBalanceNote,
  );
  if (!result.ok) return fail(t.accountNoLongerExists);

  revalidateApp();
  return done(t.startingBalanceCorrected);
}

export async function deleteAccountAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  await requireAuth();
  const settings = await getSettings();
  const locale = isLocale(settings.language) ? settings.language : "en";
  const t = getDictionary(locale).accounts;
  const common = getDictionary(locale).common;
  const id = String(formData.get("id") ?? "").trim();
  if (!id) return fail(common.nothingToDelete);

  const result = await deleteAccountIfSafe(id);
  if (!result.ok) return fail(t.archiveInstead);

  revalidateApp();
  return done(t.accountDeleted);
}
