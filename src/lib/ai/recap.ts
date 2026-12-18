/**
 * C6, the period recap: once a pay period has closed, three or four plain
 * lines about how it went, on the Dashboard. Cadence computes every figure
 * (the period summary, K5/K6); the fast model only words them, and an answer
 * with any number not among the facts is dropped (validateNumbers). Pure;
 * the loader is src/lib/data/ai-recap.ts.
 */
import { z } from "zod";

import { formatMoney } from "@/lib/currency";
import { stringsIn, validateNumbers } from "@/lib/llm/guardrails";

export const RecapSchema = z.object({
  lines: z.array(z.string()),
  tone: z.enum(["good", "mixed", "tight"]),
});
export type RecapAnswer = z.infer<typeof RecapSchema>;

export interface RecapCategory {
  name: string;
  budget: number | null;
  spent: number;
}

/** What the recap may say, all computed by Cadence for the closed period. Money in the display currency. */
export interface RecapFacts {
  language: "en" | "es";
  period: string;
  currency: string;
  income: number;
  /** Budget spending (K6): what the budgets answer for. */
  spent: number;
  /** Every expense, recurring payments included. */
  totalSpent: number;
  budget: number;
  /** budget - spent; negative is over. */
  left: number;
  categories: RecapCategory[];
  /** The same half of the month one month earlier, for a comparison. Null when it has no data. */
  previous: { period: string; spent: number; income: number } | null;
}

/** The facts with every amount also written the way the recap must write it. */
export function recapFactsForPrompt(facts: RecapFacts) {
  const money = (amount: number) => formatMoney(Math.round(amount), facts.currency, { maximumFractionDigits: 0 });
  const overCategories = facts.categories.filter((category) => category.budget !== null && category.spent > category.budget);
  return {
    language: facts.language,
    period: facts.period,
    // The verdict, decided here so the wording never has to judge it.
    verdict: facts.left < 0 ? "over_budget" : overCategories.length > 0 ? "within_budget_with_overspent_categories" : "within_budget",
    income: money(facts.income),
    budget: money(facts.budget),
    budgetSpending: money(facts.spent),
    underBudgetBy: facts.left >= 0 ? money(facts.left) : null,
    overBudgetBy: facts.left < 0 ? money(-facts.left) : null,
    allSpendingIncludingRecurring: money(facts.totalSpent),
    categories: facts.categories.map((category) => ({
      name: category.name,
      budgetSpending: money(category.spent),
      budget: category.budget === null ? null : money(category.budget),
      overBy: category.budget !== null && category.spent > category.budget ? money(category.spent - category.budget) : null,
    })),
    previousSameHalf: facts.previous
      ? {
          period: facts.previous.period,
          budgetSpending: money(facts.previous.spent),
          income: money(facts.previous.income),
          budgetSpendingWent: facts.spent > facts.previous.spent ? "up" : facts.spent < facts.previous.spent ? "down" : "same",
        }
      : null,
  };
}

export const RECAP_SYSTEM = [
  "You write a short recap of one closed pay period for a personal finance app's dashboard.",
  "You receive the period's figures as JSON, already computed and already written out. Your job is only wording.",
  "",
  "Rules:",
  "- Write 3 or 4 lines, each one plain sentence of at most 20 words, in the language given by `language` (en: English; es: Spanish as spoken in the Dominican Republic, neutral and friendly, tú form, and write \"período\").",
  "- Copy figures exactly as they appear (currency code and thousands separators included). Never compute a new number: no sums, differences, percentages or averages of your own.",
  "- Line 1 states `verdict` plainly, with underBudgetBy or overBudgetBy. Then the one or two categories that matter most (an overBy first, otherwise the largest budgetSpending). When previousSameHalf is not null, end with how budget spending compares with it (budgetSpendingWent), comparing budgetSpending with budgetSpending only - never mix it with allSpendingIncludingRecurring or income.",
  "- Never mention JSON field names. Category names are the owner's own: copy them exactly as written, even when they are in another language than the recap - never translate them.",
  "- In Spanish, say \"lo gastado en tus presupuestos\" for budgetSpending and \"todo lo gastado, pagos fijos incluidos\" for allSpendingIncludingRecurring; avoid \"gastos de presupuesto\".",
  "Every statement must restate facts from the JSON: never add causes (fees, interest), consequences, savings or judgments that the JSON does not state. Copy category, goal, account and payment names exactly as written, in any language - never translate them.",
  "- Write like a person who knows their money talking to them plainly: everyday words, \"you\", short sentences, what it means for their money first. Never talk about how the text was made - no candidates, keys, options, criteria, \"the data\" or \"the current date\".",
  "- No advice, no exclamation marks, no emoji, no greetings.",
  "- tone: good for within_budget, mixed for within_budget_with_overspent_categories, tight for over_budget.",
].join("\n");

/** The per-call content: the facts as JSON. */
export function recapContent(facts: RecapFacts): string {
  return JSON.stringify(recapFactsForPrompt(facts));
}

/** Rejects a recap with the wrong number of lines, an overlong line, or a number not in the facts. */
export function validateRecap(answer: RecapAnswer, facts: RecapFacts): string | null {
  if (answer.lines.length < 2 || answer.lines.length > 4) return "line count";
  if (answer.lines.some((line) => line.length > 200 || line.trim().length === 0)) return "line length";
  const numbers = validateNumbers(stringsIn(answer.lines), recapFactsForPrompt(facts));
  return numbers.ok ? null : `numbers:${numbers.offending.join(",")}`;
}
