/**
 * Loads the Smart Inbox's spending signals (src/lib/spending-signals.ts):
 * the current period's summary for the pace, the charges that paid each
 * recurring payment for price changes, recent charges for duplicates and
 * unusual amounts, posted occurrences against the bank's own rows, the card
 * data points for the foreign-currency cost, and uncategorized expenses.
 * Reads only.
 */
import { CARD_ACCOUNT_CURRENCY, CARD_CURRENCIES, cardDataPoints, type CardCharge, type RatePublication } from "@/lib/card-rate";
import { convert } from "@/lib/currency";
import { addDays, appTimeZone } from "@/lib/date";
import { num, round2 } from "@/lib/money";
import { daysElapsedInPeriod } from "@/lib/period";
import { prisma } from "@/lib/prisma";
import {
  FX_DAYS,
  UNCATEGORIZED_DAYS,
  UNCATEGORIZED_MIN,
  duplicateSignals,
  fxSignal,
  missedSignals,
  paceSignals,
  priceSignals,
  type SpendingSignals,
} from "@/lib/spending-signals";
import { isTransferTaxKey } from "@/lib/transfer-tax";

import { findExtraordinaryCandidates } from "@/lib/data/extraordinary";
import { getPeriodSummary } from "@/lib/data/period-summary";

import type { AppContext } from "@/lib/data/context";

const BANK_SOURCES = ["CSV", "GMAIL", "OUTLOOK"] as const;

export async function loadSpendingSignals(context: AppContext): Promise<SpendingSignals> {
  const today = context.today;
  const toDisplay = (amount: number, currency: string) => convert(amount, currency, context.displayCurrency, context.rates);
  const [summary, items, recentCharges, posted, publicationRows, cardRows, uncategorized] = await Promise.all([
    getPeriodSummary(context.currentPeriod, context),
    prisma.recurringItem.findMany({
      where: { active: true, accountId: { not: null } },
      select: {
        id: true,
        name: true,
        account: { select: { currency: true } },
        settlements: { orderBy: { dueDate: "asc" }, take: 12, select: { dueDate: true, transaction: { select: { amount: true, currency: true } } } },
      },
    }),
    prisma.transaction.findMany({
      where: { type: "EXPENSE", source: { not: "RECURRING" }, transferId: null, date: { gte: addDays(today, -30), lte: today } },
      select: { id: true, accountId: true, date: true, amount: true, currency: true, note: true, categoryId: true, isExtraordinary: true },
    }),
    prisma.transaction.findMany({
      where: { type: "EXPENSE", source: "RECURRING", isBankFigure: false, date: { gte: addDays(today, -45), lte: addDays(today, -1) } },
      select: { externalId: true, accountId: true, date: true, amount: true, currency: true, note: true },
    }),
    prisma.bpdRatePublication.findMany({ orderBy: { asOf: "asc" } }),
    prisma.transaction.findMany({
      where: { type: "EXPENSE", isBankFigure: true, originalCurrency: { in: [...CARD_CURRENCIES] }, account: { currency: CARD_ACCOUNT_CURRENCY }, date: { gte: addDays(today, -FX_DAYS) } },
      select: { id: true, date: true, createdAt: true, type: true, isBankFigure: true, amount: true, currency: true, originalAmount: true, originalCurrency: true, account: { select: { currency: true } } },
    }),
    prisma.transaction.findMany({
      where: { type: "EXPENSE", categoryId: null, source: { not: "RECURRING" }, transferId: null, date: { gte: addDays(today, -UNCATEGORIZED_DAYS), lte: today } },
      select: { date: true, amount: true, currency: true },
    }),
  ]);

  // Pace: budget spending per category against its budget, at today's pace.
  const pace = paceSignals(
    summary.categories.flatMap((line) =>
      line.categoryId && line.budget !== null ? [{ categoryId: line.categoryId, name: line.name, budget: line.budget, spent: line.budgetSpent }] : [],
    ),
    daysElapsedInPeriod(today, context.currentPeriod),
    context.currentPeriod.totalDays,
  );

  // Price: the charges that paid each payment's occurrences (the user's own
  // entries, in the account's currency), latest against the one before.
  const price = priceSignals(
    items.flatMap((item) =>
      item.account
        ? [
            {
              itemId: item.id,
              name: item.name,
              currency: item.account.currency,
              charges: item.settlements.map((settlement) => ({
                date: settlement.dueDate,
                amount: round2(convert(num(settlement.transaction.amount), settlement.transaction.currency, item.account!.currency, context.rates)),
              })),
            },
          ]
        : [],
    ),
  );

  const chargeRows = recentCharges.map((row) => ({ id: row.id, accountId: row.accountId, date: row.date, amount: num(row.amount), currency: row.currency, description: row.note ?? "" }));
  const duplicate = duplicateSignals(chargeRows);

  // Unusual: the last two weeks' categorized charges the extraordinary rule trips on.
  const lastTwoWeeks = recentCharges.filter((row) => row.categoryId && !row.isExtraordinary && row.date.getTime() >= addDays(today, -14).getTime());
  const hits = await findExtraordinaryCandidates(
    lastTwoWeeks.map((row) => ({ key: row.id, categoryId: row.categoryId as string, amount: num(row.amount), currency: row.currency })),
    context,
  );
  const unusual = lastTwoWeeks.flatMap((row) => {
    const hit = hits.get(row.id);
    return hit ? [{ id: row.id, description: row.note ?? "", amount: round2(toDisplay(num(row.amount), row.currency)), currency: context.displayCurrency, categoryName: hit.categoryName, median: round2(hit.median), date: row.date }] : [];
  });

  // Missed: posted occurrences against the bank's own rows on the same accounts.
  const postedOccurrences = posted.flatMap((row) => {
    if (!row.externalId || isTransferTaxKey(row.externalId)) return [];
    const separator = row.externalId.lastIndexOf(":");
    if (separator <= 0) return [];
    return [{ key: row.externalId, itemId: row.externalId.slice(0, separator), name: row.note ?? "", accountId: row.accountId, dueDate: row.date, amount: num(row.amount), currency: row.currency }];
  });
  const accountIds = [...new Set(postedOccurrences.map((occurrence) => occurrence.accountId))];
  const bankRows =
    accountIds.length === 0
      ? []
      : await prisma.transaction.findMany({
          where: { accountId: { in: accountIds }, source: { in: [...BANK_SOURCES] }, date: { gte: addDays(today, -60) } },
          select: { accountId: true, date: true, amount: true, currency: true },
        });
  const missed = missedSignals(
    postedOccurrences,
    bankRows.map((row) => ({ accountId: row.accountId, date: row.date, amount: num(row.amount), currency: row.currency })),
  );

  // FX: the converter's own data points (cardDataPoints) over the window.
  const publications: RatePublication[] = publicationRows.map((row) => ({
    asOf: row.asOf,
    dollarSellRate: num(row.dollarSellRate),
    euroSellRate: num(row.euroSellRate),
    dollarBuyRate: row.dollarBuyRate === null ? null : num(row.dollarBuyRate),
    euroBuyRate: row.euroBuyRate === null ? null : num(row.euroBuyRate),
  }));
  const charges: CardCharge[] = cardRows.map((row) => ({
    id: row.id,
    date: row.date,
    createdAt: row.createdAt,
    type: row.type,
    isBankFigure: row.isBankFigure,
    amount: num(row.amount),
    currency: row.currency,
    accountCurrency: row.account.currency,
    originalAmount: row.originalAmount === null ? null : num(row.originalAmount),
    originalCurrency: row.originalCurrency,
  }));
  const timeZone = appTimeZone();
  const points = CARD_CURRENCIES.flatMap((currency) => cardDataPoints(charges, publications, currency, timeZone));
  const fx = fxSignal(points, addDays(today, -FX_DAYS));

  const uncategorizedSignal =
    uncategorized.length >= UNCATEGORIZED_MIN
      ? {
          count: uncategorized.length,
          total: round2(uncategorized.reduce((sum, row) => sum + toDisplay(num(row.amount), row.currency), 0)),
          currency: context.displayCurrency,
          oldest: uncategorized.reduce((oldest, row) => (row.date < oldest ? row.date : oldest), uncategorized[0].date),
        }
      : null;

  return {
    pace,
    price,
    duplicate,
    unusual,
    missed,
    fx,
    uncategorized: uncategorizedSignal,
    currency: context.displayCurrency,
    periodKey: context.currentPeriod.key,
  };
}
