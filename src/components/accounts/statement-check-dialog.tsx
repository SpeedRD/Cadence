"use client";

/**
 * C3 on an account's page: "Check a statement". The owner picks a PDF or CSV;
 * the server reads it (AI extraction, then Cadence's own deterministic
 * matching) and forgets it. The result lists what differs, each with a
 * one-tap fix: use the bank's amount, or add a missing line with its
 * suggested category. Nothing changes until a fix is tapped.
 */
import { FileSearch, LoaderCircle } from "lucide-react";
import { useRef, useState, useTransition } from "react";
import { toast } from "sonner";

import { AiLabel } from "@/components/ai/ai-suggestion";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { formatMoney } from "@/lib/currency";
import { fromISODate } from "@/lib/date";
import { formatDate } from "@/lib/date-format";
import { getDictionary, type Locale } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { addStatementRowAction, checkStatementAction, fixStatementAmountAction } from "@/server/actions/ai";

import type { LineView, RowView, StatementCheck } from "@/lib/data/ai-statement";

function Section({ title, count, children, hint }: { title: string; count: number; children: React.ReactNode; hint?: string }) {
  return (
    <section className="space-y-2" data-statement-section={title}>
      <h3 className="flex items-baseline justify-between gap-2 text-sm font-medium">
        {title}
        <span className="figure text-hint text-muted-foreground">{count}</span>
      </h3>
      {hint ? <p className="text-hint text-muted-foreground">{hint}</p> : null}
      {children}
    </section>
  );
}

export function StatementCheckDialog({ accountId, accountCurrency, locale }: { accountId: string; accountCurrency: string; locale: Locale }) {
  const t = getDictionary(locale).ai.statement;
  const [open, setOpen] = useState(false);
  const [check, setCheck] = useState<StatementCheck | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<Set<string>>(new Set());
  const [pending, start] = useTransition();
  const [busy, setBusy] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const ai = getDictionary(locale).ai;

  const money = (amount: number, currency = accountCurrency) => formatMoney(amount, currency);
  const day = (iso: string) => {
    const date = fromISODate(iso);
    return date ? formatDate(date, locale) : iso;
  };
  const signed = (item: { amount: number; direction: "debit" | "credit" }) => `${item.direction === "debit" ? "−" : "+"} ${money(item.amount)}`;

  const run = () => {
    const file = fileRef.current?.files?.[0];
    if (!file) return;
    setError(null);
    setCheck(null);
    setDone(new Set());
    start(async () => {
      const formData = new FormData();
      formData.set("accountId", accountId);
      formData.set("statement", file);
      const result = await checkStatementAction(formData).catch(() => null);
      // The file input is cleared once read: nothing of the file stays on the page either.
      if (fileRef.current) fileRef.current.value = "";
      if (!result) return setError(ai.unavailable.failed);
      if (result.ok) return setCheck(result.check);
      const reason = result.reason;
      setError(
        reason === "too_large"
          ? t.tooLarge
          : reason === "wrong_type"
            ? t.wrongType
            : reason === "empty"
              ? t.noLines
              : reason === "disabled" || reason === "no_key" || reason === "budget_month" || reason === "budget_day"
                ? ai.unavailable[reason]
                : ai.unavailable.failed,
      );
    });
  };

  const fix = (key: string, task: () => Promise<{ ok: boolean }>) => {
    setBusy(key);
    void task()
      .then((result) => {
        if (result.ok) setDone((previous) => new Set(previous).add(key));
        else toast.error(t.fixFailed);
      })
      .catch(() => toast.error(t.fixFailed))
      .finally(() => setBusy(null));
  };

  const pairRow = (pair: { line: LineView; row: RowView }, kind: "amount" | "fx") => {
    const key = `${kind}:${pair.row.id}`;
    return (
      <li key={key} className="flex flex-wrap items-start justify-between gap-2 py-2 first:pt-0 last:pb-0">
        <div className="min-w-0 text-sm">
          <p className="break-words">{pair.line.description}</p>
          <p className="text-hint text-muted-foreground">
            {day(pair.line.date)}
            {pair.line.originalCurrency && pair.line.originalAmount !== null ? ` · ${money(pair.line.originalAmount, pair.line.originalCurrency)}` : null}
          </p>
          <p className="text-hint">
            {t.bank}: <span className="figure">{money(pair.line.amount)}</span> · {t.cadence}:{" "}
            <span className="figure">{money(pair.row.amount)}</span>
          </p>
        </div>
        {pair.row.fixable ? (
          <Button
            type="button"
            size="xs"
            variant="outline"
            className="max-sm:min-h-9"
            disabled={done.has(key) || busy === key}
            onClick={() => fix(key, () => fixStatementAmountAction({ transactionId: pair.row.id, accountId, bankAmount: pair.line.amount }))}
          >
            {done.has(key) ? t.fixed : t.useBank}
          </Button>
        ) : null}
      </li>
    );
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm">
          <FileSearch className="size-3.5" />
          {t.open}
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle className="flex flex-wrap items-center gap-2">
            {t.title}
            <AiLabel locale={locale} />
          </DialogTitle>
          <DialogDescription>{t.description}</DialogDescription>
        </DialogHeader>

        <div className="grid min-w-0 gap-2">
          <Label htmlFor="statement-file">{t.file}</Label>
          <div className="flex flex-wrap items-center gap-2">
            <Input id="statement-file" ref={fileRef} type="file" accept=".pdf,.csv,application/pdf,text/csv" className="max-w-xs" disabled={pending} />
            <Button type="button" size="sm" className="max-sm:min-h-11" disabled={pending} onClick={run}>
              {pending ? <LoaderCircle className="size-3.5 animate-spin" /> : null}
              {pending ? t.checking : t.check}
            </Button>
          </div>
          {error ? (
            <p className="text-sm text-destructive" role="alert">
              {error}
            </p>
          ) : null}
        </div>

        {check ? (
          // min-w-0: the dialog is a grid, and the matched list's one-line
          // descriptions would otherwise widen its column past a phone's width.
          <div className="min-w-0 space-y-5" data-statement-result>
            <div className="space-y-1 text-sm">
              <p>{t.summary(check.lineCount, check.matched.length)}</p>
              {check.period.start && check.period.end ? <p className="text-hint text-muted-foreground">{t.period(day(check.period.start), day(check.period.end))}</p> : null}
              {check.balanced === false ? <p className="text-hint text-[var(--warning)]">{t.unbalanced}</p> : null}
              {check.dropped > 0 ? <p className="text-hint text-muted-foreground">{t.dropped(check.dropped)}</p> : null}
            </div>

            {check.closing ? (
              <div className="flex flex-wrap items-baseline justify-between gap-2 rounded-md border border-border/70 p-3 text-sm" data-statement-closing>
                <span>
                  {t.closing}: <span className="figure">{money(check.closing.statement)}</span>
                </span>
                <span className={cn("text-hint", Math.abs(check.closing.difference) < 0.005 ? "text-[var(--good)]" : "text-[var(--warning)]")}>
                  {Math.abs(check.closing.difference) < 0.005 ? t.closingMatches : t.closingDiffers(money(check.closing.difference))}
                </span>
              </div>
            ) : null}

            <Section title={t.amountMismatch} count={check.amountMismatch.length}>
              {check.amountMismatch.length === 0 ? <p className="text-hint text-muted-foreground">{t.nothing}</p> : <ul className="divide-y divide-border/70">{check.amountMismatch.map((pair) => pairRow(pair, "amount"))}</ul>}
            </Section>

            <Section title={t.fxDiffers} count={check.fxDiffers.length}>
              {check.fxDiffers.length === 0 ? <p className="text-hint text-muted-foreground">{t.nothing}</p> : <ul className="divide-y divide-border/70">{check.fxDiffers.map((pair) => pairRow(pair, "fx"))}</ul>}
            </Section>

            <Section title={t.missingInCadence} count={check.missingInCadence.length}>
              {check.missingInCadence.length === 0 ? (
                <p className="text-hint text-muted-foreground">{t.nothing}</p>
              ) : (
                <ul className="divide-y divide-border/70">
                  {check.missingInCadence.map((line) => {
                    const key = `add:${line.index}`;
                    return (
                      <li key={key} className="flex flex-wrap items-start justify-between gap-2 py-2 first:pt-0 last:pb-0">
                        <div className="min-w-0 text-sm">
                          <p className="break-words">{line.description}</p>
                          <p className="text-hint text-muted-foreground">
                            {day(line.date)} · <span className="figure">{signed(line)}</span> · {line.categoryName ?? t.noCategory}
                          </p>
                        </div>
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          className="max-sm:min-h-9"
                          disabled={done.has(key) || busy === key}
                          onClick={() =>
                            fix(key, () =>
                              addStatementRowAction({
                                accountId,
                                date: line.date,
                                description: line.description,
                                amount: line.amount,
                                direction: line.direction,
                                originalAmount: line.originalAmount,
                                originalCurrency: line.originalCurrency,
                                categoryId: line.categoryId,
                              }),
                            )
                          }
                        >
                          {done.has(key) ? t.added : t.add}
                        </Button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </Section>

            <Section title={t.missingInBank} count={check.missingInBank.length} hint={check.missingInBank.length > 0 ? t.missingInBankHint : undefined}>
              {check.missingInBank.length === 0 ? (
                <p className="text-hint text-muted-foreground">{t.nothing}</p>
              ) : (
                <ul className="divide-y divide-border/70">
                  {check.missingInBank.map((row) => (
                    <li key={row.id} className="flex items-baseline justify-between gap-2 py-1.5 text-sm first:pt-0 last:pb-0">
                      <span className="min-w-0 break-words">
                        {row.description || "-"} <span className="text-hint text-muted-foreground">· {day(row.date)}</span>
                      </span>
                      <span className="figure shrink-0">{signed(row)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </Section>

            <Section title={t.matched} count={check.matched.length}>
              <ul className="space-y-1 text-hint text-muted-foreground">
                {check.matched.slice(0, 50).map((pair) => (
                  <li key={pair.row.id} className="flex justify-between gap-2">
                    <span className="min-w-0 truncate">
                      {day(pair.line.date)} · {pair.line.description}
                    </span>
                    <span className="figure shrink-0">{signed(pair.line)}</span>
                  </li>
                ))}
              </ul>
            </Section>
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
