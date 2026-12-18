import { ChevronLeft, Pencil } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";

import { AccountDialog } from "@/components/accounts/account-dialog";
import { StatementCheckDialog } from "@/components/accounts/statement-check-dialog";
import { PageHeader } from "@/components/page-header";
import { SourceBadge } from "@/components/source-badge";
import { EmptyState, Stat } from "@/components/stat";
import {
  OneOffIncomeBadge,
  TaxedTransferBadge,
  TransferTaxEstimateBadge,
  ReimbursementBadge,
  ReimbursementProgressLine,
  SharedExpenseBadge,
} from "@/components/transactions/shared-expense-badges";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { rateLine } from "@/lib/account-money";
import { formatMoney } from "@/lib/currency";
import { getAccountLedger, transferTaxSettingOf } from "@/lib/data/accounts";
import { getAppContext } from "@/lib/data/context";
import { toISODate } from "@/lib/date";
import { getDictionary } from "@/lib/i18n";
import { labelFor } from "@/lib/labels";
import { prisma } from "@/lib/prisma";
import { aiAvailable, readBudgetConfig } from "@/lib/llm/budget";
import { cn } from "@/lib/utils";

export const metadata = { title: "Account - Cadence" };

export default async function AccountDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const context = await getAppContext();
  const t = getDictionary(context.language).accounts;
  const common = getDictionary(context.language).common;
  const transactionsT = getDictionary(context.language).transactions;
  const [ledger, categories] = await Promise.all([
    getAccountLedger(id, context),
    // For the account form's transfer tax setting.
    prisma.category.findMany({ where: { kind: "EXPENSE" }, orderBy: { name: "asc" }, select: { id: true, name: true } }),
  ]);
  if (!ledger) notFound();

  const { account, rows, totals } = ledger;

  return (
    <div className="space-y-5">
      <Button asChild variant="ghost" size="xs" className="-ml-2">
        <Link href="/accounts">
          <ChevronLeft className="size-3.5" />
          {t.accountsBreadcrumb}
        </Link>
      </Button>

      <PageHeader
        title={account.name}
        description={`${labelFor(common.accountTypeLabels, account.type)} · ${account.currency}`}
        actions={
          <div className="flex flex-wrap items-center gap-2">
          {aiAvailable(readBudgetConfig()) ? <StatementCheckDialog accountId={account.id} accountCurrency={account.currency} locale={context.language} /> : null}
          <AccountDialog
            values={{
              id: account.id,
              name: account.name,
              type: account.type,
              currency: account.currency,
              transferTax: transferTaxSettingOf(account),
            }}
            locale={context.language}
            categories={categories}
            trigger={
              <Button variant="outline" size="sm">
                <Pencil className="size-3.5" />
                {common.edit}
              </Button>
            }
          />
          </div>
        }
      />

      <Card>
        <CardContent className="grid gap-6 sm:grid-cols-2 lg:grid-cols-5">
          <Stat
            label={t.balance}
            value={formatMoney(ledger.balance, account.currency)}
            hint={[
              account.currency !== context.displayCurrency
                ? formatMoney(ledger.displayBalance, context.displayCurrency)
                : t.transactionCount(rows.length),
              // Rows dated after today are not in the balance (D42).
              ...(ledger.scheduled !== 0
                ? [t.scheduledAfterToday(formatMoney(ledger.scheduled, account.currency, { signDisplay: "always" }))]
                : []),
            ].join(" · ")}
          />
          <Stat
            label={t.incomeIn}
            value={formatMoney(totals.inflow, account.currency)}
            hint={t.byTransactionDate}
          />
          <Stat
            label={t.spendingOut}
            value={formatMoney(totals.outflow, account.currency)}
            hint={t.byTransactionDate}
          />
          <Stat
            label={t.netTransfers}
            value={formatMoney(
              totals.transfersIn - totals.transfersOut,
              account.currency,
              { signDisplay: "always" },
            )}
            hint={t.inOut(
              formatMoney(totals.transfersIn, account.currency),
              formatMoney(totals.transfersOut, account.currency),
            )}
          />
          <Stat
            label={t.netExternal}
            value={formatMoney(
              totals.externalIn - totals.externalOut,
              account.currency,
              { signDisplay: "always" },
            )}
            hint={t.inOut(
              formatMoney(totals.externalIn, account.currency),
              formatMoney(totals.externalOut, account.currency),
            )}
          />
        </CardContent>
      </Card>

      {rows.length === 0 ? (
        <EmptyState
          title={t.noActivityTitle}
          description={t.noActivityDescription}
          action={
            <Button asChild size="sm">
              <Link href="/transactions">{t.addTransaction}</Link>
            </Button>
          }
        />
      ) : (
        <Card className="py-0">
          <CardContent className="px-0">
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-[104px]">{common.date}</TableHead>
                    <TableHead>{common.description}</TableHead>
                    <TableHead className="hidden md:table-cell">{common.source}</TableHead>
                    <TableHead className="text-right">{t.colChange}</TableHead>
                    <TableHead className="text-right">{t.balance}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.map((row) => (
                    <TableRow key={row.id}>
                      <TableCell className="figure figure-sm text-xs text-muted-foreground">
                        {toISODate(row.date)}
                      </TableCell>
                      <TableCell>
                        <div className="flex flex-col gap-0.5">
                          <span className="truncate text-sm">
                            {row.note ??
                              (row.type === "TRANSFER"
                                ? row.transferDirection === "OUT"
                                  ? t.transferTo(row.counterpartAccountName ?? t.anotherAccount)
                                  : t.transferFrom(row.counterpartAccountName ?? t.anotherAccount)
                                : row.type === "EXTERNAL_TRANSFER"
                                  ? (row.transferDirection === "OUT" ? transactionsT.externalTransferOut : transactionsT.externalTransferIn)
                                  : row.type === "OPENING_BALANCE"
                                    ? t.openingBalanceAmountLabel
                                    : (row.categoryName ?? common.uncategorized))}
                          </span>
                          {row.categoryName || row.isOneOffIncome || row.isTaxedTransfer || row.transferTaxEstimate || row.yourShare !== null || row.reimburses ? (
                            <span className="flex flex-wrap items-center gap-1.5 text-hint text-muted-foreground">
                              {row.categoryName ? (
                                <>
                                  <span
                                    className="size-1.5 rounded-full"
                                    style={{
                                      backgroundColor:
                                        row.categoryColor ?? "var(--muted-foreground)",
                                    }}
                                  />
                                  {row.categoryName}
                                </>
                              ) : null}
                              {/* The same row badges the Transactions table shows. */}
                              {row.isOneOffIncome ? <OneOffIncomeBadge locale={context.language} /> : null}
                              {row.transferTaxEstimate ? <TransferTaxEstimateBadge locale={context.language} /> : null}
                              {row.isTaxedTransfer ? <TaxedTransferBadge locale={context.language} /> : null}
                              {row.yourShare !== null ? (
                                <SharedExpenseBadge
                                  yourShare={row.yourShare}
                                  currency={row.currency}
                                  locale={context.language}
                                />
                              ) : null}
                              {row.reimburses ? (
                                <ReimbursementBadge reimburses={row.reimburses} locale={context.language} />
                              ) : null}
                            </span>
                          ) : null}
                          {row.reimbursement ? (
                            <ReimbursementProgressLine
                              progress={row.reimbursement}
                              currency={row.currency}
                              locale={context.language}
                            />
                          ) : null}
                        </div>
                      </TableCell>
                      <TableCell className="hidden md:table-cell">
                        <SourceBadge
                          source={row.source}
                          isTransfer={row.type === "TRANSFER" || row.type === "EXTERNAL_TRANSFER"}
                          labels={common.sourceLabels}
                          transferLabel={row.type === "EXTERNAL_TRANSFER" ? transactionsT.externalTransferBadge : t.transfer}
                        />
                      </TableCell>
                      <TableCell className="text-right">
                        <span
                          className={cn(
                            "figure text-sm",
                            row.effect > 0 && row.type === "INCOME" && "text-[var(--good)]",
                            (row.type === "TRANSFER" || row.type === "EXTERNAL_TRANSFER") && "text-muted-foreground",
                          )}
                        >
                          {row.effect > 0 ? "+" : "-"}
                          {formatMoney(Math.abs(row.effect), account.currency)}
                        </span>
                        {/* What it was entered as, when that was another currency (K7). */}
                        {row.originalCurrency !== null && row.originalAmount !== null && row.rate !== null ? (
                          <p className="text-hint whitespace-normal text-muted-foreground">
                            {transactionsT.enteredAs(
                              formatMoney(row.originalAmount, row.originalCurrency),
                              rateLine(row.originalCurrency, row.currency, row.rate),
                            )}
                          </p>
                        ) : null}
                      </TableCell>
                      <TableCell className="figure text-right text-sm text-muted-foreground">
                        {formatMoney(row.runningBalance, account.currency)}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
