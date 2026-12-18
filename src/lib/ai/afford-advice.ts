/**
 * C2, Afford advice: on "Get advice" under a verdict, Cadence evaluates a
 * few alternatives to the purchase as entered - the first payment a pay
 * period later, more installments, another account - with the same checks
 * (A1/A2 figures only), and the reasoning model recommends one and explains
 * it in a few plain points: timing, installments or account, and what each
 * does to goal money and the next periods. The model only chooses among the
 * evaluated options and words them; every number it writes must be among the
 * facts. "Use this" fills the form with the option (the owner's tap), which
 * checks it again. Pure; the loader is src/lib/data/ai-afford.ts.
 */
import { z } from "zod";

import { formatMoney } from "@/lib/currency";
import { fromISODate } from "@/lib/date";
import { formatDate } from "@/lib/date-format";
import { stringsIn, validateNumbers } from "@/lib/llm/guardrails";

export const AffordAdviceSchema = z.object({
  /** The id of the option to recommend ("current" to keep the purchase as entered). */
  recommendation: z.string(),
  headline: z.string(),
  points: z.array(z.string()),
});
export type AffordAdvice = z.infer<typeof AffordAdviceSchema>;

export type AffordOptionKind = "current" | "later" | "installments" | "account";

/** One evaluated option, every figure from evaluateAffordRequest. Money in `currency` unless named otherwise. */
export interface AffordOptionFacts {
  id: string;
  kind: AffordOptionKind;
  /** What changes, for the form: the new values, or none for "current". */
  change: { firstDate?: string; installments?: number; accountId?: string };
  accountName: string;
  firstDate: string;
  lastDate: string;
  installments: number;
  perPayment: number;
  outcome: "fits" | "over_plan" | "cannot_pay";
  /** The period over its plan by the most, and by how much (display currency); null when none is. */
  overPlan: { period: string; amount: number } | null;
  /** How many periods go over the plan. */
  periodsOverPlan: number;
  /** The first date the account could not pay, and how much it would be short (account currency); null when it can pay. */
  cannotPay: { date: string; amount: number; currency: string } | null;
  /** Goal money the payments would take in all, over every period (display currency). */
  goalMoneyTaken: number;
  /** The largest equal payment that fits the plan / the account can pay; null when the option fits. */
  largestFit: number | null;
  largestPayable: number | null;
}

export interface AffordAdviceFacts {
  language: "en" | "es";
  purchase: string;
  total: number;
  currency: string;
  displayCurrency: string;
  options: AffordOptionFacts[];
  /** The dated goals the plan periods are estimated to fund, for context. */
  goals: string[];
}

export function affordFactsForPrompt(facts: AffordAdviceFacts) {
  const money = (amount: number, currency = facts.currency) => formatMoney(amount, currency);
  const display = (amount: number) => formatMoney(amount, facts.displayCurrency);
  const day = (iso: string) => {
    const date = fromISODate(iso);
    return date ? formatDate(date, facts.language) : iso;
  };
  return {
    language: facts.language,
    purchase: facts.purchase,
    total: money(facts.total),
    goals: facts.goals,
    options: facts.options.map((option) => ({
      id: option.id,
      kind: option.kind,
      account: option.accountName,
      firstDate: day(option.firstDate),
      lastDate: day(option.lastDate),
      installments: option.installments,
      perPayment: money(option.perPayment),
      outcome: option.outcome,
      overPlan: option.overPlan ? { period: option.overPlan.period, amount: display(option.overPlan.amount) } : null,
      periodsOverPlan: option.periodsOverPlan,
      cannotPay: option.cannotPay ? { date: day(option.cannotPay.date), amount: money(option.cannotPay.amount, option.cannotPay.currency) } : null,
      goalMoneyTaken: display(option.goalMoneyTaken),
      largestFit: option.largestFit === null ? null : money(option.largestFit),
      largestPayable: option.largestPayable === null ? null : money(option.largestPayable),
    })),
  };
}

export const AFFORD_ADVICE_SYSTEM = [
  "You advise one person on a purchase they are about to make in installments. Cadence already evaluated the purchase as entered (`current`) and a few alternatives with its own checks; you choose the best option and explain it.",
  "",
  "How to read an option: outcome fits = the account can pay every payment and every pay period keeps its plan; over_plan = it can be paid, but the period's plan goes over by overPlan (the money would come from budgets, goal savings or the buffer); cannot_pay = on cannotPay.date the account's projected balance, after everything due and its buffer, would be short by cannotPay.amount. goalMoneyTaken is goal savings the payments would eat into.",
  "",
  "Choose by: never cannot_pay if any option can be paid; then fits over over_plan; then less goal money taken and fewer periods over the plan; then fewer installments and an earlier finish. Keep `current` if it already fits.",
  "",
  "Every statement must restate facts from the JSON: never add causes (fees, interest), consequences, savings or judgments that the JSON does not state. Copy category, goal, account and payment names exactly as written, in any language - never translate them.",
  "Each point must add a fact the others do not: no point may restate the headline or another point. Compare options only by their own fields.",
  "Return recommendation (an option id), a headline of at most 14 words, and 2 to 4 points of at most 26 words each: what to do, the timing or installments or account, and the effect on goal savings and the coming pay periods. Use only figures and dates from the JSON, written exactly as given; never compute a new number. Never mention JSON field names or option ids. Write in the language given by `language` (en: English; es: Spanish as spoken in the Dominican Republic, tú form). No emoji, no exclamation marks.",
].join("\n");

export function affordAdviceContent(facts: AffordAdviceFacts): string {
  return JSON.stringify(affordFactsForPrompt(facts));
}

export function validateAffordAdvice(answer: AffordAdvice, facts: AffordAdviceFacts): string | null {
  if (!facts.options.some((option) => option.id === answer.recommendation)) return "recommendation";
  if (answer.points.length < 1 || answer.points.length > 5) return "points";
  if (answer.headline.length > 140 || answer.points.some((point) => point.length > 260 || !point.trim())) return "length";
  // The model must never steer to an option the account cannot pay while one it can exists.
  const chosen = facts.options.find((option) => option.id === answer.recommendation)!;
  if (chosen.outcome === "cannot_pay" && facts.options.some((option) => option.outcome !== "cannot_pay")) return "unpayable choice";
  const numbers = validateNumbers(stringsIn([answer.headline, ...answer.points]), affordFactsForPrompt(facts));
  return numbers.ok ? null : `numbers:${numbers.offending.join(",")}`;
}
