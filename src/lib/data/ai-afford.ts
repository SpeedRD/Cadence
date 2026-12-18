/**
 * C2's loader: evaluates the purchase as entered and a few alternatives with
 * Afford's own checks (evaluateAffordRequest - the three outcomes with
 * today's spending, the cash check to the next pay and the income learned
 * from paychecks), turns each verdict into facts, and asks the reasoning
 * model for its note. The answer is cached by the purchase's inputs and the
 * facts' hash, so checking the same purchase again never pays twice. Reads
 * only: nothing is recorded, and "Use this" only fills the form.
 */
import {
  AFFORD_ADVICE_SYSTEM,
  AffordAdviceSchema,
  affordAdviceContent,
  validateAffordAdvice,
  type AffordAdviceFacts,
  type AffordOptionFacts,
} from "@/lib/ai/afford-advice";
import { MAX_INSTALLMENTS, type AffordVerdict } from "@/lib/afford";
import { toISODate } from "@/lib/date";
import { formatPeriodShort } from "@/lib/date-format";
import { aiAvailable, readBudgetConfig, type AiBudgetConfig } from "@/lib/llm/budget";
import { runStructured, type AiFailReason } from "@/lib/llm/client";
import { inputHash } from "@/lib/llm/guardrails";
import { round2 } from "@/lib/money";
import { nextPeriod, periodForDate, periodInfo } from "@/lib/period";
import { prisma } from "@/lib/prisma";

import { evaluateAffordRequest, type AffordContext, type AffordInput } from "@/lib/data/afford";

function optionFacts(id: string, kind: AffordOptionFacts["kind"], change: AffordOptionFacts["change"], verdict: AffordVerdict, accountName: string, perPayment: number, locale: "en" | "es"): AffordOptionFacts {
  const summary = verdict.summary;
  const installments = verdict.installments;
  return {
    id,
    kind,
    change,
    accountName,
    firstDate: toISODate(installments[0]?.date ?? new Date()),
    lastDate: toISODate(installments[installments.length - 1]?.date ?? new Date()),
    installments: installments.length,
    perPayment,
    outcome: verdict.outcome,
    overPlan: summary?.overPlan ? { period: formatPeriodShort(summary.overPlan.period, locale), amount: round2(summary.overPlan.amount) } : null,
    periodsOverPlan: verdict.periods.filter((period) => period.overPlan).length,
    cannotPay: summary?.cannotPay ? { date: toISODate(summary.cannotPay.date), amount: summary.cannotPay.amount, currency: summary.cannotPay.currency } : null,
    goalMoneyTaken: round2(verdict.periods.reduce((sum, period) => sum + (period.overPlan?.sources.goals ?? 0), 0)),
    largestFit: summary?.largestFit ? summary.largestFit.amount : null,
    largestPayable: summary?.largestPayable ? summary.largestPayable.amount : null,
    spentSoFar: verdict.periods.find((period) => period.flexible.spent !== null)?.flexible.spent ?? null,
    cash: tightestCash(verdict),
  };
}

/** The period whose cash check leaves least above the buffer at its lowest point, as advice facts; null without a cash check. */
function tightestCash(verdict: AffordVerdict): AffordOptionFacts["cash"] {
  let tightest: AffordVerdict["periods"][number] | null = null;
  for (const period of verdict.periods) {
    if (!period.cash) continue;
    const margin = period.cash.window.lowest.balance - period.cash.buffer;
    if (!tightest?.cash || margin < tightest.cash.window.lowest.balance - tightest.cash.buffer) tightest = period;
  }
  const cash = tightest?.cash;
  if (!tightest || !cash) return null;
  return {
    lowest: cash.window.lowest.balance,
    lowestDate: toISODate(cash.window.lowest.date),
    aboveBuffer: round2(cash.window.lowest.balance - cash.buffer),
    endBalance: cash.window.endBalance,
    endDate: toISODate(cash.window.end),
    currency: tightest.account.currency,
  };
}

/** The purchase as entered and its alternatives, each evaluated; null when the purchase itself cannot be evaluated. */
export async function loadAffordAdviceFacts(input: AffordInput, context: AffordContext): Promise<AffordAdviceFacts | null> {
  const base = await evaluateAffordRequest(input, context);
  if (!base.ok) return null;
  const accounts = await prisma.account.findMany({ where: { status: "ACTIVE" }, orderBy: { name: "asc" }, select: { id: true, name: true } });
  const nameOf = (id: string) => accounts.find((account) => account.id === id)?.name ?? "";
  const options: AffordOptionFacts[] = [optionFacts("current", "current", {}, base.verdict, nameOf(input.accountId), base.recorded.amount, context.language)];

  const tryOption = async (id: string, kind: AffordOptionFacts["kind"], change: AffordOptionFacts["change"], next: AffordInput) => {
    const evaluated = await evaluateAffordRequest(next, context);
    if (evaluated.ok) options.push(optionFacts(id, kind, change, evaluated.verdict, nameOf(next.accountId), evaluated.recorded.amount, context.language));
  };

  // A pay period later: the first payment on the first day of the period
  // after the one it lands in now.
  const later = periodInfo(nextPeriod(periodForDate(input.firstDate))).start;
  await tryOption("later", "later", { firstDate: toISODate(later) }, { ...input, firstDate: later });
  // More installments: twice as many, and three times for a short plan.
  for (const factor of input.installments <= 6 ? [2, 3] : [2]) {
    const count = Math.min(MAX_INSTALLMENTS, input.installments * factor);
    if (count > input.installments) await tryOption(`installments_${count}`, "installments", { installments: count }, { ...input, installments: count });
  }
  // Another account: up to two of the others.
  for (const account of accounts.filter((account) => account.id !== input.accountId).slice(0, 2)) {
    await tryOption(`account_${account.id}`, "account", { accountId: account.id }, { ...input, accountId: account.id });
  }

  const goals = [...new Set(base.verdict.periods.flatMap((period) => period.estimatedGoals.map((goal) => goal.name)))];
  return {
    language: context.language,
    purchase: input.name,
    total: input.totalAmount,
    currency: input.currency,
    displayCurrency: context.displayCurrency,
    options,
    goals,
  };
}

export type AffordAdviceOutcome =
  | { ok: true; text: string; recommended: AffordOptionFacts; cached: boolean }
  | { ok: false; reason: AiFailReason | "not_evaluable" };

/** What the answer is cached under: the purchase as entered and the hash of the facts it was given. */
export function affordAdviceCacheKey(input: AffordInput, facts: AffordAdviceFacts) {
  const { acknowledged, ...purchase } = input as AffordInput & { acknowledged?: boolean };
  void acknowledged;
  return { purchase, facts: inputHash(facts) };
}

export async function getAffordAdvice(input: AffordInput, facts: AffordAdviceFacts, config?: AiBudgetConfig): Promise<AffordAdviceOutcome> {
  const result = await runStructured({
    feature: "afford_advice",
    tier: "reasoning",
    system: AFFORD_ADVICE_SYSTEM,
    content: affordAdviceContent(facts),
    schema: AffordAdviceSchema,
    maxTokens: 900,
    effort: "low",
    validate: (answer) => validateAffordAdvice(answer, facts),
    cache: { key: affordAdviceCacheKey(input, facts), ttlHours: 24 },
    config,
  });
  if (!result.ok) return { ok: false, reason: result.reason };
  const recommended = facts.options.find((option) => option.id === result.data.recommendation)!;
  return { ok: true, text: result.data.text.trim(), recommended, cached: result.cached };
}

/**
 * The note under a verdict, end to end: nothing at all is loaded or asked
 * while AI is off or the key is missing; otherwise the facts are evaluated
 * and the model asked (or its cached answer reused). The server action and
 * the harness both call this.
 */
export async function affordAdviceFor(input: AffordInput, context: AffordContext, config: AiBudgetConfig = readBudgetConfig()): Promise<AffordAdviceOutcome> {
  if (!aiAvailable(config)) return { ok: false, reason: config.enabled ? "no_key" : "disabled" };
  const facts = await loadAffordAdviceFacts(input, context);
  if (!facts) return { ok: false, reason: "not_evaluable" };
  return getAffordAdvice(input, facts, config);
}
