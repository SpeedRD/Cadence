/**
 * Banco Popular's weekly tax on outgoing transfers ("PAGO IMPUESTO 0.20 DGII
 * N TRANS POR $<base> Del <Fri> Al <Thu>"): a share of the week's transfers
 * to other people, debited the day after the week ends.
 *
 *   week      Friday through Thursday (transferTaxWeek)
 *   charge    the Friday after it, one row per account and week
 *   base      every outgoing row of the week on the account marked
 *             Transaction.isTaxedTransfer, in the account's currency
 *   tax       base x rate%, rounded half up to the cent on the week's total
 *             (taxOn) - the bank rounds the total, never each transfer
 *
 * What is taxed is the user's to say (Transaction.isTaxedTransfer): transfers
 * to other people are, card purchases, incoming money and transfers to the
 * user's own accounts are not (the bank once taxed an own-account transfer;
 * the default leaves them out). A CSV row the bank describes as a transfer to
 * someone ("MB a ...", "IB a ...", "Pago ACH ...") starts out taxed
 * (defaultTaxedFromDescription); a manual entry and a recurring Payment start
 * out not, and the user turns them on.
 *
 * Posting writes the charge (postDueTransferTaxes, in the recurring posting
 * run - src/lib/recurring-posting.ts) as a RECURRING expense whose externalId
 * is transferTaxKey(account, Friday): the period commitments (K2) read it as
 * a posted occurrence, a bank line brought in later is put to the user as
 * "It's the posted charge" by the posted-duplicate matcher, and the unique
 * (source, externalId) key backs up the account's weekly cursor. Until a week
 * is charged its tax is an outstanding commitment in the period its Friday
 * falls in, from the same base: the taxed rows already in the ledger and the
 * taxed recurring Payments still to post in the week (src/lib/data/period
 * -commitments.ts).
 *
 * Pure - no Prisma - so the harness and client components import it.
 */
import { addDays, fromISODate, toISODate } from "@/lib/date";

/** The tax's default rate, in percent. */
export const DEFAULT_TRANSFER_TAX_RATE = 0.2;
/** The charge's default description. */
export const DEFAULT_TRANSFER_TAX_DESCRIPTION = "Pago Impuesto 0.20 DGII";
/** The category a new tax setting files the charge under, by name, when it exists. */
export const DEFAULT_TRANSFER_TAX_CATEGORY = "Bills";
/** getUTCDay() of the day a week starts on (and its charge falls on): Friday. */
export const TRANSFER_TAX_WEEK_START_DAY = 5;

/** An account's transfer tax setting as the Accounts form shows and saves it. */
export interface TransferTaxSetting {
  enabled: boolean;
  /** Percent. */
  rate: number;
  categoryId: string | null;
  description: string;
}

/** One taxed week: Friday `start` through Thursday `end`, charged on `chargeDay`, the Friday after. */
export interface TransferTaxWeek {
  start: Date;
  end: Date;
  chargeDay: Date;
}

/** The Friday-Thursday week `day` falls in, and the Friday it is charged on. */
export function transferTaxWeek(day: Date): TransferTaxWeek {
  const back = (day.getUTCDay() - TRANSFER_TAX_WEEK_START_DAY + 7) % 7;
  const start = addDays(day, -back);
  return { start, end: addDays(start, 6), chargeDay: addDays(start, 7) };
}

/** The week starting on Friday `start` (as transferTaxWeek gives it). */
export function weekStartingOn(start: Date): TransferTaxWeek {
  return { start, end: addDays(start, 6), chargeDay: addDays(start, 7) };
}

/**
 * The tax on a week's `base` at `ratePercent`, rounded half up to the cent:
 * in whole cents and millionths so 0.005 never rounds the wrong way through
 * binary fractions. 0 for no base.
 */
export function taxOn(base: number, ratePercent: number): number {
  if (!(base > 0) || !(ratePercent > 0)) return 0;
  const baseCents = Math.round(base * 100);
  // The rate in ten-thousandths of a percent (0.20% -> 2000): cents x units
  // / 1e6 is the tax in cents.
  const rateUnits = Math.round(ratePercent * 10000);
  return Math.floor((baseCents * rateUnits + 500000) / 1000000) / 100;
}

/** The pseudo item id every one of an account's weekly charges shares (its "series"). */
export function transferTaxSeriesId(accountId: string): string {
  return `transfer-tax:${accountId}`;
}

/**
 * The externalId of an account's charge for the week charged on
 * `chargeDay`: shaped like recurringExternalId (`<series>:<YYYY-MM-DD>`), so
 * the readers of posted occurrences take it as one, and a series id no
 * recurring item ever has.
 */
export function transferTaxKey(accountId: string, chargeDay: Date): string {
  return `${transferTaxSeriesId(accountId)}:${toISODate(chargeDay)}`;
}

/** Whether an occurrence key, a RECURRING row's externalId or an item id is a transfer tax's. */
export function isTransferTaxKey(key: string | null | undefined): boolean {
  return typeof key === "string" && key.startsWith("transfer-tax:");
}

/** The account a transfer tax key or series id belongs to, or null for anything else. */
export function accountIdFromTransferTaxKey(key: string): string | null {
  if (!isTransferTaxKey(key)) return null;
  const rest = key.slice("transfer-tax:".length);
  const separator = rest.indexOf(":");
  return separator < 0 ? rest : rest.slice(0, separator);
}

/** The charge day inside a transfer tax key, or null. */
export function chargeDayFromTransferTaxKey(key: string): Date | null {
  if (!isTransferTaxKey(key)) return null;
  const date = key.slice(key.lastIndexOf(":") + 1);
  return /^\d{4}-\d{2}-\d{2}$/.test(date) ? fromISODate(date) : null;
}

/**
 * Whether a row may carry Transaction.isTaxedTransfer: money leaving the
 * account - an expense, or the outgoing side of a transfer (to another of
 * the user's accounts, or out of the app's view).
 */
export function canBeTaxedTransfer(row: { type: string; transferDirection?: string | null }): boolean {
  if (row.type === "EXPENSE") return true;
  return (row.type === "TRANSFER" || row.type === "EXTERNAL_TRANSFER") && row.transferDirection === "OUT";
}

/**
 * Whether a bank line describes a transfer to someone else, the ones the
 * bank taxes: "MB a ..." (mobile banking), "IB a ..." (internet banking) and
 * "Pago ACH ...". Case and leading spaces are ignored; a card purchase, a
 * deposit or anything else is not.
 */
export function defaultTaxedFromDescription(description: string | null | undefined): boolean {
  const text = (description ?? "").trim().toLowerCase();
  return text.startsWith("mb a ") || text.startsWith("ib a ") || text.startsWith("pago ach");
}

/** One row of a week's base: an outgoing taxed row, in the account's currency. */
export interface TaxedRow {
  date: Date;
  amount: number;
}

/**
 * Each week's base, keyed by the week's start (YYYY-MM-DD): the taxed rows
 * summed by the week their date falls in, to the cent.
 */
export function weeklyBases(rows: readonly TaxedRow[]): Map<string, number> {
  const bases = new Map<string, number>();
  for (const row of rows) {
    const key = toISODate(transferTaxWeek(row.date).start);
    bases.set(key, Math.round(((bases.get(key) ?? 0) + row.amount) * 100) / 100);
  }
  return bases;
}

/**
 * The weeks posting charges on `today` for an account whose cursor stands
 * at `nextWindow` (the Friday starting the first week not yet charged): each
 * week from there whose charge day has come, oldest first, at most `limit`.
 */
export function dueTransferTaxWeeks(nextWindow: Date, today: Date, limit = 60): TransferTaxWeek[] {
  const weeks: TransferTaxWeek[] = [];
  for (let week = weekStartingOn(nextWindow); week.chargeDay.getTime() <= today.getTime() && weeks.length < limit; week = weekStartingOn(week.chargeDay)) {
    weeks.push(week);
  }
  return weeks;
}

/**
 * Where a new tax setting starts its cursor: the week `today` falls in. The
 * weeks before were charged by the bank before Cadence knew of the tax, and
 * their lines are already in the ledger or on their way by CSV.
 */
export function initialTransferTaxCursor(today: Date): Date {
  return transferTaxWeek(today).start;
}
