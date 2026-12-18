/**
 * C5's loader: the owner's expense categories and their own categorized
 * rows (the few-shot examples), then one cached call per batch of rows
 * through the AI client. Reads only; nothing is categorized until the owner
 * taps a suggestion.
 */
import {
  CATEGORIZE_BATCH,
  CATEGORIZE_SYSTEM,
  CategorizeSchema,
  categorizeContent,
  similarExamples,
  usableSuggestions,
  validateCategorize,
  type CategorizedExample,
  type CategorizeRow,
  type CategorySuggestion,
} from "@/lib/ai/categorize";
import { suggestCategoryName } from "@/lib/categorization-rules";
import { runStructured, type AiFailReason } from "@/lib/llm/client";
import { prisma } from "@/lib/prisma";

/** How many of the owner's categorized rows the examples are picked from. */
const HISTORY_ROWS = 600;

export async function loadCategorizeContext(): Promise<{ categories: { id: string; name: string }[]; history: CategorizedExample[] }> {
  const [categories, rows] = await Promise.all([
    prisma.category.findMany({ where: { kind: "EXPENSE" }, orderBy: { name: "asc" }, select: { id: true, name: true } }),
    prisma.transaction.findMany({
      where: { type: "EXPENSE", categoryId: { not: null }, note: { not: null }, source: { in: ["MANUAL", "CSV", "GMAIL", "OUTLOOK"] } },
      orderBy: { date: "desc" },
      take: HISTORY_ROWS,
      select: { note: true, category: { select: { name: true } } },
    }),
  ]);
  return {
    categories,
    history: rows.flatMap((row) => (row.note && row.category ? [{ description: row.note, category: row.category.name }] : [])),
  };
}

export type CategorizeOutcome =
  | { ok: true; suggestions: (CategorySuggestion & { categoryId: string })[] }
  | { ok: false; reason: AiFailReason };

/**
 * Suggestions for `rows`: only expense rows the rules cannot categorize are
 * sent, in batches of CATEGORIZE_BATCH, each answer cached by its inputs. A
 * batch that fails is left out (its rows simply get no suggestion); if every
 * batch fails, the reason of the first is returned.
 */
export async function suggestCategories(rows: readonly CategorizeRow[]): Promise<CategorizeOutcome> {
  const pending = rows.filter((row) => row.description.trim() && !suggestCategoryName(row.description, "EXPENSE"));
  if (pending.length === 0) return { ok: true, suggestions: [] };
  const context = await loadCategorizeContext();
  if (context.categories.length === 0) return { ok: true, suggestions: [] };
  const names = context.categories.map((category) => category.name);
  const idByName = new Map(context.categories.map((category) => [category.name, category.id]));

  const suggestions: (CategorySuggestion & { categoryId: string })[] = [];
  let firstFailure: AiFailReason | null = null;
  let anyOk = false;
  for (let start = 0; start < pending.length; start += CATEGORIZE_BATCH) {
    const batch = pending.slice(start, start + CATEGORIZE_BATCH);
    const examples = similarExamples(batch, context.history);
    const result = await runStructured({
      feature: "categorize",
      tier: "fast",
      system: CATEGORIZE_SYSTEM,
      content: categorizeContent({ categories: names, examples, rows: batch }),
      schema: CategorizeSchema,
      maxTokens: 300 + batch.length * 80,
      effort: "low",
      thinking: "off",
      validate: (answer) => validateCategorize(answer, batch),
      cache: { key: { names, examples, batch: batch.map((row) => [row.id, row.description, row.amount, row.currency]) }, ttlHours: 24 * 14 },
    });
    if (!result.ok) {
      firstFailure ??= result.reason;
      continue;
    }
    anyOk = true;
    for (const suggestion of usableSuggestions(result.data, names)) {
      const categoryId = idByName.get(suggestion.category);
      if (categoryId) suggestions.push({ ...suggestion, categoryId });
    }
  }
  return anyOk || !firstFailure ? { ok: true, suggestions } : { ok: false, reason: firstFailure };
}
