import { ArrowRightLeft, Plus, Upload } from "lucide-react";
import Link from "next/link";

import { PageHeader } from "@/components/page-header";
import { EmptyState } from "@/components/stat";
import { TransactionDialog } from "@/components/transactions/transaction-dialog";
import { TransactionFilters } from "@/components/transactions/transaction-filters";
import { TransactionTable } from "@/components/transactions/transaction-table";
import { TransferDialog } from "@/components/transactions/transfer-dialog";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { currenciesFitForWriting, formatMoney } from "@/lib/currency";
import { getAppContext } from "@/lib/data/context";
import { listEarmarkOptions } from "@/lib/data/earmark-targets";
import { loadAdoptedWindows } from "@/lib/data/period-income";
import { loadDepositEarmarks } from "@/lib/data/earmarks";
import { getDictionary } from "@/lib/i18n";
import {
  listOpenSharedExpenses,
  listTransactions,
  summarizeTransactions,
  PAGE_SIZE,
  type TransactionFilters as Filters,
} from "@/lib/data/transactions";
import { fromISODate, toISODate } from "@/lib/date";
import { prisma } from "@/lib/prisma";

export const metadata = { title: "Transactions - Cadence" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

function single(value: string | string[] | undefined): string | undefined {
  if (Array.isArray(value)) return value[0];
  return value || undefined;
}

export default async function TransactionsPage({
  searchParams,
}: {
  searchParams: SearchParams;
}) {
  const params = await searchParams;
  const context = await getAppContext();
  const t = getDictionary(context.language).transactions;

  const filters: Filters = {
    accountId: single(params.account),
    categoryId: single(params.category),
    type: single(params.type),
    source: single(params.source),
    from: fromISODate(single(params.from) ?? "") ?? undefined,
    to: fromISODate(single(params.to) ?? "") ?? undefined,
    query: single(params.q),
    page: Number(single(params.page) ?? 1) || 1,
  };

  const [accounts, accountsForEdit, categories, result, totals] = await Promise.all([
    prisma.account.findMany({
      orderBy: { name: "asc" },
      where: { status: "ACTIVE" },
      select: { id: true, name: true, currency: true, transferTaxEnabled: true },
    }),
    // Every account regardless of status, so the edit dialogs for existing
    // transactions/transfers can still show (and keep selected) an account
    // that's since been archived - see TransactionTable below. The "create
    // new" pickers above must keep using the active-only `accounts` list.
    prisma.account.findMany({
      orderBy: { name: "asc" },
      select: { id: true, name: true, currency: true, transferTaxEnabled: true },
    }),
    prisma.category.findMany({
      orderBy: { name: "asc" },
      select: { id: true, name: true, color: true },
    }),
    listTransactions(filters, context),
    summarizeTransactions(filters, context),
  ]);
  // What a new deposit can be linked to, plus whatever this page's deposits
  // already point at, so editing one of them keeps its link on offer.
  // And the upcoming payments a deposit can be set aside for, with what this
  // page's deposits are already set aside for, and where a confirmed check-in
  // adopted deposits as pay (those are not offered).
  const [openSharedExpenses, earmarkOptions, depositEarmarks, adoptedWindows] = await Promise.all([
    listOpenSharedExpenses(
      context,
      result.rows
        .map((row) => row.reimbursesTransactionId)
        .filter((id): id is string => id !== null),
    ),
    listEarmarkOptions(context),
    loadDepositEarmarks(result.rows.map((row) => row.id)),
    loadAdoptedWindows(),
  ]);

  const buildPageHref = (page: number) => {
    const next = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
      const flat = single(value);
      if (flat && key !== "page") next.set(key, flat);
    }
    if (page > 1) next.set("page", String(page));
    const search = next.toString();
    return search ? `/transactions?${search}` : "/transactions";
  };

  const today = toISODate(context.today);
  const hasAccounts = accounts.length > 0;
  // Same test as TransactionFilters' Clear button: any parameter but the page.
  const hasFilters = Object.entries(params).some(
    ([key, value]) => key !== "page" && single(value) !== undefined,
  );

  return (
    <div className="space-y-5">
      <PageHeader
        title={t.title}
        description={t.recordsSummary(result.total, formatMoney(totals.expense, context.displayCurrency), formatMoney(totals.income, context.displayCurrency))}
        actions={
          <>
            <Button asChild variant="ghost" size="sm">
              <Link href="/transactions/import">
                <Upload className="size-3.5" />
                {t.importCsv}
              </Link>
            </Button>
            {accounts.length > 1 ? (
              <TransferDialog
                accounts={accounts}
                values={{ date: today, currency: context.displayCurrency }}
                locale={context.language}
                trigger={
                  <Button variant="outline" size="sm">
                    <ArrowRightLeft className="size-3.5" />
                    {t.transfer}
                  </Button>
                }
              />
            ) : null}
            {hasAccounts ? (
              <TransactionDialog
                accounts={accounts}
                categories={categories}
                openSharedExpenses={openSharedExpenses}
                earmarkOptions={earmarkOptions}
                adoptedWindows={adoptedWindows}
                values={{ date: today, currency: context.displayCurrency }}
                rates={context.rates.rates}
                writableCurrencies={currenciesFitForWriting(context.rates)}
                locale={context.language}
                trigger={
                  <Button size="sm" className="max-sm:hidden">
                    <Plus className="size-3.5" />
                    {t.new}
                  </Button>
                }
              />
            ) : null}
          </>
        }
        titleAction={
          hasAccounts ? (
            <TransactionDialog
              accounts={accounts}
              categories={categories}
              openSharedExpenses={openSharedExpenses}
              earmarkOptions={earmarkOptions}
              adoptedWindows={adoptedWindows}
              values={{ date: today, currency: context.displayCurrency }}
              rates={context.rates.rates}
              writableCurrencies={currenciesFitForWriting(context.rates)}
              locale={context.language}
              trigger={
                <Button size="sm">
                  <Plus className="size-3.5" />
                  {t.new}
                </Button>
              }
            />
          ) : null
        }
      />

      <TransactionFilters
        // The search box keeps its own draft; remount when q changes from
        // outside it (the empty state's Clear filters link) so it empties too.
        key={single(params.q) ?? ""}
        accounts={accounts}
        categories={categories}
        locale={context.language}
        values={{
          account: single(params.account),
          category: single(params.category),
          type: single(params.type),
          source: single(params.source),
          from: single(params.from),
          to: single(params.to),
          q: single(params.q),
        }}
      />

      {!hasAccounts ? (
        <EmptyState
          title={t.addAccountFirstTitle}
          description={t.needAccountDescription}
          action={
            <Button asChild size="sm">
              <Link href="/accounts">{t.goToAccounts}</Link>
            </Button>
          }
        />
      ) : result.rows.length === 0 && hasFilters ? (
        // A filter miss, not an empty ledger: no "yet", and the way out sits
        // with the message rather than only in the filter block above.
        <EmptyState
          title={t.noMatchesTitle}
          description={t.noMatchFilters}
          action={
            <Button asChild size="sm">
              <Link href="/transactions">{t.clearFilters}</Link>
            </Button>
          }
        />
      ) : result.rows.length === 0 ? (
        <EmptyState
          title={t.nothingHereTitle}
          description={t.noTransactionsDescription}
        />
      ) : (
        <Card className="py-0">
          <CardContent className="px-0">
            <TransactionTable
              rows={result.rows}
              accounts={accountsForEdit}
              categories={categories}
              openSharedExpenses={openSharedExpenses}
              earmarkOptions={earmarkOptions}
              adoptedWindows={adoptedWindows}
              depositEarmarks={Object.fromEntries(depositEarmarks)}
              displayCurrency={context.displayCurrency}
              rates={context.rates.rates}
              writableCurrencies={currenciesFitForWriting(context.rates)}
              locale={context.language}
            />
          </CardContent>
        </Card>
      )}

      {result.pageCount > 1 ? (
        <div className="flex items-center justify-between text-sm">
          <p className="text-muted-foreground tnum">
            {t.pageOf(result.page, result.pageCount, PAGE_SIZE)}
          </p>
          <div className="flex gap-2">
            <Button
              asChild={result.page > 1}
              variant="outline"
              size="sm"
              disabled={result.page <= 1}
            >
              {result.page > 1 ? (
                <Link href={buildPageHref(result.page - 1)}>{t.previous}</Link>
              ) : (
                <span>{t.previous}</span>
              )}
            </Button>
            <Button
              asChild={result.page < result.pageCount}
              variant="outline"
              size="sm"
              disabled={result.page >= result.pageCount}
            >
              {result.page < result.pageCount ? (
                <Link href={buildPageHref(result.page + 1)}>{t.next}</Link>
              ) : (
                <span>{t.next}</span>
              )}
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
