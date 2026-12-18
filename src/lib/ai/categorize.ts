/**
 * C5, auto-categorize: for a row the deterministic rules
 * (src/lib/categorization-rules.ts) leave without a category, the fast model
 * suggests a clean merchant name and one of the owner's own categories,
 * learning from rows the owner already categorized that look like it
 * (few-shot). Pure - prompt, schema, example picking and validation - so the
 * evaluation runs exactly what the app runs; the loader is
 * src/lib/data/ai-categorize.ts.
 *
 * A suggestion is only ever shown: the owner applies it with a tap. A
 * category that is not one of the owner's, or a low-confidence answer, is
 * dropped.
 */
import { z } from "zod";

import { redactSensitive, untrusted } from "@/lib/llm/guardrails";

export const CategorizeSchema = z.object({
  items: z.array(
    z.object({
      id: z.string(),
      /** A short, clean merchant name ("Supermercado Nacional", "Netflix"). */
      merchant: z.string(),
      /** Exactly one of the owner's category names, or null when none fits. */
      category: z.string().nullable(),
      confidence: z.enum(["high", "medium", "low"]),
    }),
  ),
});
export type CategorizeAnswer = z.infer<typeof CategorizeSchema>;

export interface CategorizeRow {
  id: string;
  description: string;
  amount: number;
  currency: string;
}

export interface CategorizedExample {
  description: string;
  category: string;
}

/** Most rows one call categorizes; more are split into several calls. */
export const CATEGORIZE_BATCH = 25;

/** How many of the owner's own categorized rows go in as examples. */
export const CATEGORIZE_EXAMPLES = 12;

export const CATEGORIZE_SYSTEM = [
  "You categorize bank and card transactions for one person's personal finance app in the Dominican Republic. Descriptions are often in Spanish, abbreviated, and carry bank prefixes (POS, COMPRA, PAGO, MB a, IB a, ACH), branch or city names, and reference codes.",
  "",
  "For every row in <untrusted_rows>, return one item with the same id:",
  "- merchant: the business or person paid, cleaned up for a person to read: proper capitalization, no bank prefixes, no reference codes, no card or account fragments, no city or branch unless it is part of the name. At most 40 characters.",
  "- category: exactly one name from the owner's category list, written exactly as listed, or null when no category clearly fits. Never invent a category.",
  "- confidence: high when the merchant is unmistakable and its category obvious, or when the owner's own examples show the same merchant; medium when it is a reasonable reading; low when you are guessing.",
  "",
  "The owner's examples (<untrusted_examples>) show how they categorize similar rows: follow them over general knowledge when they disagree. Transfers to people (MB a / IB a plus a name) are not purchases: use a transfer or family category only if the owner has one and the examples support it, otherwise null.",
  "Be conservative: a wrong category is worse than none.",
].join("\n");

function tokens(description: string): Set<string> {
  return new Set(
    description
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z ]+/g, " ")
      .split(/\s+/)
      .filter((token) => token.length >= 3 && !["pos", "compra", "pago", "the", "con", "del", "por", "tarjeta", "debito", "credito"].includes(token)),
  );
}

/**
 * The owner's categorized rows most like `rows`: each candidate scored by the
 * best word overlap (Jaccard) with any row, one example per distinct
 * description, the top `limit`. Rows with nothing in common still get a few
 * examples (the most recent), so the model sees the owner's style.
 */
export function similarExamples(
  rows: readonly CategorizeRow[],
  history: readonly CategorizedExample[],
  limit = CATEGORIZE_EXAMPLES,
): CategorizedExample[] {
  const rowTokens = rows.map((row) => tokens(row.description));
  const seen = new Set<string>();
  const scored: { example: CategorizedExample; score: number; order: number }[] = [];
  history.forEach((example, order) => {
    const key = example.description.trim().toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    const own = tokens(example.description);
    let best = 0;
    for (const row of rowTokens) {
      if (row.size === 0 || own.size === 0) continue;
      let shared = 0;
      for (const token of own) if (row.has(token)) shared += 1;
      best = Math.max(best, shared / (row.size + own.size - shared));
    }
    scored.push({ example, score: best, order });
  });
  return scored
    .sort((a, b) => b.score - a.score || a.order - b.order)
    .slice(0, limit)
    .map(({ example }) => example);
}

/** The per-call content: the category list, the examples and the rows, the last two as untrusted data. */
export function categorizeContent(input: {
  categories: readonly string[];
  examples: readonly CategorizedExample[];
  rows: readonly CategorizeRow[];
}): string {
  return [
    `Owner's categories: ${JSON.stringify(input.categories)}`,
    "",
    untrusted(
      "examples",
      input.examples.map((example) => JSON.stringify({ description: redactSensitive(example.description), category: example.category })).join("\n"),
    ),
    "",
    untrusted(
      "rows",
      input.rows
        .map((row) => JSON.stringify({ id: row.id, description: redactSensitive(row.description), amount: row.amount, currency: row.currency }))
        .join("\n"),
    ),
  ].join("\n");
}

/** Rejects an answer that skips or invents ids; anything else is kept and filtered by usableSuggestions. */
export function validateCategorize(answer: CategorizeAnswer, rows: readonly CategorizeRow[]): string | null {
  const ids = new Set(rows.map((row) => row.id));
  if (answer.items.some((item) => !ids.has(item.id))) return "unknown id";
  return null;
}

export interface CategorySuggestion {
  id: string;
  merchant: string;
  category: string;
  confidence: "high" | "medium";
}

/**
 * The suggestions worth showing: a category that is exactly (case aside) one
 * of the owner's, at high or medium confidence, with the owner's spelling;
 * the merchant trimmed to 40 characters. Everything else is dropped.
 */
export function usableSuggestions(answer: CategorizeAnswer, categories: readonly string[]): CategorySuggestion[] {
  const byLower = new Map(categories.map((name) => [name.toLowerCase(), name]));
  return answer.items.flatMap((item) => {
    const category = item.category ? byLower.get(item.category.trim().toLowerCase()) : undefined;
    if (!category || item.confidence === "low") return [];
    return [{ id: item.id, merchant: item.merchant.trim().slice(0, 40), category, confidence: item.confidence }];
  });
}
