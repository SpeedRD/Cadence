/**
 * C1, payday check-in advice: for each flexible category in Step 4, the
 * reasoning model picks one of a few amounts Cadence computed - its own
 * suggestion, the last budget, the recent average, last period's spending,
 * or the lower of the last two - and says why in one sentence (history, pace,
 * heavy payments ahead, goals). The model never computes an amount: it
 * chooses a candidate by key, and Cadence turns the key back into the
 * figure. Every reason is checked for numbers not in the facts. Applying is
 * the owner's tap (per row or "Apply all"); nothing is saved until the
 * check-in is confirmed. Pure; the loader is src/lib/data/ai-checkin.ts.
 */
import { z } from "zod";

import { formatMoney } from "@/lib/currency";
import { stringsIn, validateNumbers } from "@/lib/llm/guardrails";

export const CANDIDATE_KEYS = ["suggested", "last_budget", "average", "last_spent", "lower"] as const;
export type CandidateKey = (typeof CANDIDATE_KEYS)[number];

export const CheckinAdviceSchema = z.object({
  /** One or two sentences about the plan as a whole. */
  summary: z.string(),
  rows: z.array(z.object({ categoryId: z.string(), choice: z.enum(CANDIDATE_KEYS), why: z.string() })),
});
export type CheckinAdvice = z.infer<typeof CheckinAdviceSchema>;

export interface CheckinCategoryFacts {
  categoryId: string;
  name: string;
  /** What the row holds now (the owner's figure or the live suggestion). */
  planned: number;
  /** Cadence's suggestion, scaled to the room (resolveFlexibleCategories). */
  suggested: number;
  /** The most recent comparable period's budget for it, or null. */
  lastBudget: number | null;
  /** Average budget spending over the last complete comparable periods, or null with no history. */
  average: number | null;
  /** The newest complete comparable period's spending, or null. */
  lastSpent: number | null;
  /** How many comparable periods `average` reads. */
  periods: number;
}

export interface CheckinAdviceFacts {
  language: "en" | "es";
  period: string;
  currency: string;
  /** K4's room for flexible categories, as the wizard has it. */
  available: number;
  categories: CheckinCategoryFacts[];
  /** The plan period's largest scheduled payments. */
  heavyPayments: { name: string; amount: number; date: string }[];
  /** The goals the plan funds this period. */
  goals: { name: string; thisPeriod: number; targetDate: string | null }[];
}

/** Each category's candidate amounts by key; a key with nothing to go on is absent. */
export function candidateAmounts(category: CheckinCategoryFacts): Partial<Record<CandidateKey, number>> {
  const out: Partial<Record<CandidateKey, number>> = { suggested: category.suggested };
  if (category.lastBudget !== null) out.last_budget = category.lastBudget;
  if (category.average !== null) out.average = Math.round(category.average);
  if (category.lastSpent !== null) out.last_spent = Math.round(category.lastSpent);
  if (category.average !== null && category.lastSpent !== null) out.lower = Math.round(Math.min(category.average, category.lastSpent));
  return out;
}

/** The facts with every candidate and total written the way the advice must write them. */
export function checkinFactsForPrompt(facts: CheckinAdviceFacts) {
  const money = (amount: number) => formatMoney(amount, facts.currency, { maximumFractionDigits: 0 });
  const plannedTotal = facts.categories.reduce((sum, category) => sum + category.planned, 0);
  const suggestedTotal = facts.categories.reduce((sum, category) => sum + category.suggested, 0);
  return {
    language: facts.language,
    period: facts.period,
    currency: facts.currency,
    available: money(facts.available),
    plannedTotal: money(plannedTotal),
    suggestedTotal: money(suggestedTotal),
    categories: facts.categories.map((category) => ({
      categoryId: category.categoryId,
      name: category.name,
      planned: money(category.planned),
      historyPeriods: category.periods,
      candidates: Object.fromEntries(Object.entries(candidateAmounts(category)).map(([key, amount]) => [key, money(amount)])),
    })),
    heavyPayments: facts.heavyPayments.map((payment) => ({ ...payment, amount: money(payment.amount) })),
    goals: facts.goals.map((goal) => ({ ...goal, thisPeriod: money(goal.thisPeriod) })),
  };
}

export const CHECKIN_ADVICE_SYSTEM = [
  "You help one person set the flexible budgets (groceries, dining, transport, fun...) in their payday check-in. Cadence already computed every figure; you only choose among them and explain the choice.",
  "",
  "For every category, pick exactly one key from that category's `candidates`:",
  "- suggested: Cadence's suggestion, already scaled so all suggestions together fit `available`.",
  "- last_budget: the budget set for the same half of the month last time.",
  "- average: what the category really spent on average in recent comparable periods.",
  "- last_spent: what it spent in the most recent comparable period.",
  "- lower: the lower of average and last_spent - for a category to rein in.",
  "Choose `suggested` unless the history clearly argues otherwise. Prefer average or last_spent when the suggestion is far from what the category really spends; prefer lower when the plan is tight (large heavyPayments, goals to fund, or the suggested total near `available`). Never pick a key the category does not offer.",
  "",
  "Every statement must restate facts from the JSON: never add causes (fees, interest), consequences, savings or judgments that the JSON does not state. Copy category, goal, account and payment names exactly as written, in any language - never translate them.",
  "When you pick average or lower, and the category's last_spent is higher than the amount you picked, say so in why (you spent more last time). Mention a goal or heavy payment only as something else this pay period's money has to cover (\"Rent of DOP 18,000 is due too\"), never as part of the flexible budgets. With no history, say it once, plainly (\"Nothing to go on yet for this one\").",
  "why leads with the amount and what to do with it, then the reason, e.g. \"Keep Dining at DOP 6,000: you spent DOP 8,100 last time, and Rent of DOP 18,000 is due too.\" (figures made up). Never say \"suggested\", \"the suggestion\", \"fits the plan\" or \"competes\"; say what the person spent and what else is due.",
  "Write like a person who knows their money talking to them plainly: everyday words, \"you\", short sentences, what it means for their money first. Never talk about how the text was made - no candidates, keys, options, criteria, \"the data\" or \"the current date\".",
  "why: one sentence of at most 22 words, citing the history, a heavy payment or a goal, with figures written exactly as they appear in the JSON. summary: at most two sentences about the plan as a whole.",
  "Never mention JSON field names or candidate keys (say \"your recent average\", not \"average\" as a key; say \"no history yet\", not historyPeriods). Never compute a new number - no sums, differences or percentages of your own. Write in the language given by `language` (en: English; es: Spanish as spoken in the Dominican Republic, tú form); copy category names exactly as written, never translate them. Plain sentences only: no quotes, braces or list markers inside the text. No emoji.",
].join("\n");

export function checkinAdviceContent(facts: CheckinAdviceFacts): string {
  return JSON.stringify(checkinFactsForPrompt(facts));
}

/** Rejects an answer that names an unknown category twice, picks a missing candidate, runs long, or cites a number not in the facts. */
export function validateCheckinAdvice(answer: CheckinAdvice, facts: CheckinAdviceFacts): string | null {
  const byId = new Map(facts.categories.map((category) => [category.categoryId, category]));
  const seen = new Set<string>();
  for (const row of answer.rows) {
    const category = byId.get(row.categoryId);
    if (!category || seen.has(row.categoryId)) return "category";
    seen.add(row.categoryId);
    if (candidateAmounts(category)[row.choice] === undefined) return "choice";
    if (row.why.length > 220 || !row.why.trim()) return "length";
  }
  if (answer.summary.length > 360) return "length";
  const numbers = validateNumbers(stringsIn([answer.summary, ...answer.rows.map((row) => row.why)]), checkinFactsForPrompt(facts));
  return numbers.ok ? null : `numbers:${numbers.offending.join(",")}`;
}

export interface AppliedAdviceRow {
  categoryId: string;
  name: string;
  choice: CandidateKey;
  amount: number;
  why: string;
}

/** The advice as amounts to apply: each row's chosen candidate turned back into Cadence's figure. */
export function adviceRows(answer: CheckinAdvice, facts: CheckinAdviceFacts): AppliedAdviceRow[] {
  const byId = new Map(facts.categories.map((category) => [category.categoryId, category]));
  return answer.rows.flatMap((row) => {
    const category = byId.get(row.categoryId);
    const amount = category ? candidateAmounts(category)[row.choice] : undefined;
    return category && amount !== undefined ? [{ categoryId: row.categoryId, name: category.name, choice: row.choice, amount, why: row.why }] : [];
  });
}
