/**
 * The Smart Inbox's spending signals (C4): deterministic, computed here once,
 * and re-presented by the Inbox detectors (src/lib/insights.ts) - never a
 * second copy of this logic there. Pure - no Prisma - so the harness checks
 * every rule; src/lib/data/spending-signals.ts loads the inputs.
 *
 *   pace       a category whose budget spending, at the pace so far, ends the
 *              period over its budget
 *   price      a recurring payment whose latest charge differs from the one
 *              before it by more than PRICE_CHANGE_SHARE
 *   duplicate  two charges on one account, same amount and description,
 *              within DUPLICATE_DAYS of each other
 *   missed     a recurring payment Cadence posted, on an account whose bank
 *              rows (CSV or e-mail) already cover the days after it, with no
 *              bank row that looks like it
 *   fx         what card purchases in a foreign currency cost above the
 *              official sell rate in force for each, over the last FX_DAYS
 *   uncategorized  expenses with no category in the last UNCATEGORIZED_DAYS
 *
 * Unusual charges re-use the extraordinary detector (src/lib/extraordinary.ts).
 */
import { round2 } from "@/lib/money";

import type { CardDataPoint } from "@/lib/card-rate";

/** At least this many days into the period before a pace is judged: a first-day purchase is not a pace. */
export const PACE_MIN_DAYS = 3;
/** The pace must project at least this share over the budget. */
export const PACE_OVER_SHARE = 0.1;
/** ...and the category must already have spent at least this share of its budget. */
export const PACE_MIN_SPENT_SHARE = 0.3;

export interface PaceInput {
  categoryId: string;
  name: string;
  budget: number;
  spent: number;
}

export interface PaceSignal extends PaceInput {
  /** spent / elapsed x total days: where the period ends at this pace. */
  projected: number;
  /** projected - budget. */
  over: number;
  daysLeft: number;
}

export function paceSignals(lines: readonly PaceInput[], elapsedDays: number, totalDays: number): PaceSignal[] {
  if (elapsedDays < PACE_MIN_DAYS || totalDays <= 0 || elapsedDays >= totalDays) return [];
  return lines.flatMap((line) => {
    if (line.budget <= 0 || line.spent < line.budget * PACE_MIN_SPENT_SHARE) return [];
    const projected = round2((line.spent / elapsedDays) * totalDays);
    if (projected <= line.budget * (1 + PACE_OVER_SHARE)) return [];
    return [{ ...line, projected, over: round2(projected - line.budget), daysLeft: totalDays - elapsedDays }];
  }).sort((a, b) => b.over - a.over);
}

/** A change of more than this share between two charges of one recurring payment is a price change. */
export const PRICE_CHANGE_SHARE = 0.03;

export interface RecurringCharges {
  itemId: string;
  name: string;
  /** In the account's currency, oldest first. */
  charges: { date: Date; amount: number }[];
  currency: string;
}

export interface PriceSignal {
  itemId: string;
  name: string;
  previous: number;
  latest: number;
  currency: string;
  date: Date;
  /** latest - previous: positive is a rise. */
  change: number;
}

export function priceSignals(items: readonly RecurringCharges[]): PriceSignal[] {
  return items.flatMap((item) => {
    const charges = [...item.charges].sort((a, b) => a.date.getTime() - b.date.getTime());
    if (charges.length < 2) return [];
    const latest = charges[charges.length - 1];
    const previous = charges[charges.length - 2];
    if (previous.amount <= 0) return [];
    if (Math.abs(latest.amount - previous.amount) <= previous.amount * PRICE_CHANGE_SHARE) return [];
    return [{ itemId: item.itemId, name: item.name, previous: previous.amount, latest: latest.amount, currency: item.currency, date: latest.date, change: round2(latest.amount - previous.amount) }];
  });
}

export const DUPLICATE_DAYS = 3;

export interface ChargeRow {
  id: string;
  accountId: string;
  date: Date;
  amount: number;
  currency: string;
  description: string;
}

export interface DuplicateSignal {
  /** The two ids, sorted - the dismissal key. */
  ids: [string, string];
  accountId: string;
  description: string;
  amount: number;
  currency: string;
  dates: [Date, Date];
}

/** Lowercase letters only, so "POS SUPERMERCADO 0012" and "pos supermercado 0013" read the same. */
export function chargeKey(description: string): string {
  return description.toLowerCase().normalize("NFD").replace(/[^a-z]+/g, "");
}

export function duplicateSignals(rows: readonly ChargeRow[]): DuplicateSignal[] {
  const sorted = [...rows].sort((a, b) => a.date.getTime() - b.date.getTime() || a.id.localeCompare(b.id));
  const used = new Set<string>();
  const found: DuplicateSignal[] = [];
  for (let i = 0; i < sorted.length; i += 1) {
    const a = sorted[i];
    if (used.has(a.id) || !chargeKey(a.description)) continue;
    for (let j = i + 1; j < sorted.length; j += 1) {
      const b = sorted[j];
      if ((b.date.getTime() - a.date.getTime()) / 86_400_000 > DUPLICATE_DAYS) break;
      if (used.has(b.id) || b.accountId !== a.accountId || b.currency !== a.currency) continue;
      if (Math.abs(b.amount - a.amount) >= 0.005 || chargeKey(b.description) !== chargeKey(a.description)) continue;
      used.add(a.id);
      used.add(b.id);
      const ids = [a.id, b.id].sort() as [string, string];
      found.push({ ids, accountId: a.accountId, description: a.description, amount: a.amount, currency: a.currency, dates: [a.date, b.date] });
      break;
    }
  }
  return found;
}

/** A bank row within this many days of the due date, and this close in amount, is the posted charge seen in the bank. */
export const MISSED_DAYS = 5;
export const MISSED_AMOUNT_SHARE = 0.1;

export interface PostedOccurrence {
  key: string;
  itemId: string;
  name: string;
  accountId: string;
  dueDate: Date;
  amount: number;
  currency: string;
}

export type MissedSignal = PostedOccurrence;

/**
 * Posted occurrences the bank data does not show: only where the account's
 * bank rows already run past due + MISSED_DAYS (so a statement covering those
 * days is in), and none of them is within MISSED_DAYS and MISSED_AMOUNT_SHARE
 * of the occurrence.
 */
export function missedSignals(
  posted: readonly PostedOccurrence[],
  bankRows: readonly { accountId: string; date: Date; amount: number; currency: string }[],
): MissedSignal[] {
  return posted.filter((occurrence) => {
    const own = bankRows.filter((row) => row.accountId === occurrence.accountId);
    const coveredUntil = Math.max(0, ...own.map((row) => row.date.getTime()));
    if (coveredUntil < occurrence.dueDate.getTime() + MISSED_DAYS * 86_400_000) return false;
    return !own.some(
      (row) =>
        row.currency === occurrence.currency &&
        Math.abs(row.date.getTime() - occurrence.dueDate.getTime()) <= MISSED_DAYS * 86_400_000 &&
        Math.abs(row.amount - occurrence.amount) <= occurrence.amount * MISSED_AMOUNT_SHARE,
    );
  });
}

export const FX_DAYS = 30;

export interface FxSignal {
  /** Pesos paid above the official sell rate, summed over the window. */
  extra: number;
  charges: number;
  /** The pesos those charges cost in all. */
  paid: number;
  /** The largest single charge's extra, for the wording. */
  largest: { extra: number; date: Date; originalAmount: number; currency: string } | null;
}

/** The card's extra cost over the official rate, from the converter's data points (cardDataPoints) since `since`. */
export function fxSignal(points: readonly CardDataPoint[], since: Date): FxSignal | null {
  const recent = points.filter((point) => point.date.getTime() >= since.getTime());
  if (recent.length === 0) return null;
  let extra = 0;
  let paid = 0;
  let largest: FxSignal["largest"] = null;
  for (const point of recent) {
    const above = round2(point.amount - point.originalAmount * point.publishedSell);
    paid += point.amount;
    if (above <= 0) continue;
    extra += above;
    if (!largest || above > largest.extra) largest = { extra: above, date: point.date, originalAmount: point.originalAmount, currency: point.currency };
  }
  if (extra < 1) return null;
  return { extra: round2(extra), charges: recent.length, paid: round2(paid), largest };
}

export const UNCATEGORIZED_DAYS = 30;
/** Fewer than this many is not worth an Inbox item. */
export const UNCATEGORIZED_MIN = 3;

export interface UncategorizedSignal {
  count: number;
  total: number;
  currency: string;
  oldest: Date;
}

export interface SpendingSignals {
  pace: PaceSignal[];
  price: PriceSignal[];
  duplicate: DuplicateSignal[];
  unusual: { id: string; description: string; amount: number; currency: string; categoryName: string; median: number; date: Date }[];
  missed: MissedSignal[];
  fx: FxSignal | null;
  uncategorized: UncategorizedSignal | null;
  /** The display currency pace and uncategorized figures are in. */
  currency: string;
  /** The period the pace was judged in. */
  periodKey: string;
}
