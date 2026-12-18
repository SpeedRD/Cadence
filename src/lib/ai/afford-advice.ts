/**
 * C2, Afford advice: once a verdict is in, with no tap (fix 4), Cadence
 * evaluates a few alternatives to the purchase as entered - the first
 * payment a pay period later, more installments, another account - with the
 * same checks (spending so far, the cash check to the next pay, the income
 * learned from paychecks), and the reasoning model writes a short paragraph
 * under the verdict: what to watch, and a better timing, number of payments
 * or account only when one is clearly better - an option whose outcome
 * ranks above the purchase as entered. The model only chooses among the
 * evaluated options and words them; every number it writes must be among
 * the facts. "Use this" fills the form with the option (the owner's tap),
 * which checks it again. Pure; the loader is src/lib/data/ai-afford.ts.
 */
import { z } from "zod";

import { formatMoney } from "@/lib/currency";
import { fromISODate } from "@/lib/date";
import { formatDate } from "@/lib/date-format";
import { stringsIn, validateNumbers } from "@/lib/llm/guardrails";

export const AffordAdviceSchema = z.object({
  /** The id of the option to recommend ("current" to keep the purchase as entered). */
  recommendation: z.string(),
  /** 2 to 4 plain sentences, shown under the verdict. */
  text: z.string(),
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
  /** Budget spending so far in today's pay period, when a payment lands in it (display currency); null otherwise. Absent on older fixtures. */
  spentSoFar?: number | null;
  /**
   * The paying account's tightest point (fix 3): the lowest balance it
   * reaches before its next pay, the day, how far above its buffer that is
   * (negative: below), and its balance at the end of that stretch, all in
   * the account's currency; null without a cash check. Absent on older fixtures.
   */
  cash?: { lowest: number; lowestDate: string; aboveBuffer: number; endBalance: number; endDate: string; currency: string } | null;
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
      spentSoFar: option.spentSoFar == null ? null : display(option.spentSoFar),
      cash: option.cash
        ? {
            lowest: money(option.cash.lowest, option.cash.currency),
            lowestDate: day(option.cash.lowestDate),
            aboveBuffer: money(option.cash.aboveBuffer, option.cash.currency),
            endBalance: money(option.cash.endBalance, option.cash.currency),
            endDate: day(option.cash.endDate),
          }
        : null,
    })),
  };
}

export const AFFORD_ADVICE_SYSTEM = [
  "You add a short note under a verdict on a purchase one person is about to make in installments. Cadence already evaluated the purchase as entered (`current`) and a few alternatives with its own checks; you say what to watch and, only when one is clearly better, which alternative to take instead.",
  "",
  "How to read an option: outcome fits = the account can pay every payment and every pay period keeps its plan; over_plan = it can be paid, but the period's plan goes over by overPlan (the money would come from budgets, goal savings or the buffer), or the account dips into its buffer before its next pay; cannot_pay = on cannotPay.date the account would be short by cannotPay.amount. spentSoFar is what was already spent this pay period, counted in the plan. cash.lowest is the lowest balance the account reaches before its next pay, on cash.lowestDate, cash.aboveBuffer how far above its buffer that is, cash.endBalance its balance on cash.endDate. goalMoneyTaken is goal savings the payments would eat into.",
  "",
  "Recommend an alternative only when its outcome is better than current's (fits over over_plan over cannot_pay); among those, less goal money taken, then fewer installments and an earlier finish. Otherwise keep `current`.",
  "",
  "Every statement must restate facts from the JSON: never add causes (fees, interest), consequences, savings or judgments that the JSON does not state. Copy category, goal, account and payment names exactly as written, in any language - never translate them. Do not repeat the verdict itself; say what to watch (the tightest day, the spending already done, the goal savings at stake).",
  "Return recommendation (an option id) and text: 2 to 4 short sentences, at most 90 words in all, plain prose with no list. Use only figures and dates from the JSON, written exactly as given; never compute a new number. Never mention JSON field names or option ids. Write in the language given by `language` (en: English; es: Spanish as spoken in the Dominican Republic, tú form). No emoji, no exclamation marks.",
].join("\n");

export function affordAdviceContent(facts: AffordAdviceFacts): string {
  return JSON.stringify(affordFactsForPrompt(facts));
}

const OUTCOME_RANK: Record<AffordOptionFacts["outcome"], number> = { fits: 0, over_plan: 1, cannot_pay: 2 };

/** The sentences of a paragraph (a full stop, question or exclamation mark followed by a space or the end). */
export function sentenceCount(text: string): number {
  return text
    .split(/(?<=[.!?])\s+/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0).length;
}

export function validateAffordAdvice(answer: AffordAdvice, facts: AffordAdviceFacts): string | null {
  const chosen = facts.options.find((option) => option.id === answer.recommendation);
  if (!chosen) return "recommendation";
  const text = answer.text.trim();
  const sentences = sentenceCount(text);
  if (sentences < 2 || sentences > 4) return "sentences";
  if (text.length > 700) return "length";
  // An alternative only when it is clearly better: its outcome ranks above
  // the purchase as entered.
  const current = facts.options.find((option) => option.id === "current");
  if (chosen.id !== "current" && current && OUTCOME_RANK[chosen.outcome] >= OUTCOME_RANK[current.outcome]) return "not clearly better";
  const numbers = validateNumbers(stringsIn([text]), affordFactsForPrompt(facts));
  return numbers.ok ? null : `numbers:${numbers.offending.join(",")}`;
}
