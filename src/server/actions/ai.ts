"use server";

/**
 * The AI features' server actions. Each one reads and asks; none writes
 * anything the owner did not tap. A failure comes back as { ok: false,
 * reason } and the screen keeps working as it did before AI.
 */
import { z } from "zod";

import { getSettings, requireAuth } from "@/lib/auth";
import { aiAvailable, readBudgetConfig } from "@/lib/llm/budget";

import { revalidateApp } from "./utils";

import { getAffordAdvice, loadAffordAdviceFacts, type AffordAdviceOutcome } from "@/lib/data/ai-afford";
import { suggestCategories, type CategorizeOutcome } from "@/lib/data/ai-categorize";
import { generateRecap, loadRecapFacts } from "@/lib/data/ai-recap";
import { STATEMENT_MAX_BYTES, addStatementRow, checkStatement, fixStatementAmount, type StatementOutcome } from "@/lib/data/ai-statement";
import { getCheckinAdvice, loadCheckinAdviceFacts, type CheckinAdviceOutcome } from "@/lib/data/ai-checkin";
import { getOutlookForecast, type OutlookForecastOutcome } from "@/lib/data/ai-outlook";
import { getSubscriptionAudit, type SubscriptionAuditOutcome } from "@/lib/data/ai-subscriptions";
import { getAppContext } from "@/lib/data/context";
import { num } from "@/lib/money";
import { parsePeriodKey } from "@/lib/period";
import { affordInputSchema } from "@/lib/validation";

const categorizeInput = z
  .array(z.object({ id: z.string().min(1).max(100), description: z.string().max(500), amount: z.number().finite(), currency: z.string().min(3).max(3) }))
  .max(200);

/** C5: category suggestions for rows the rules left uncategorized (Review, CSV import). */
export async function suggestCategoriesAction(rows: unknown): Promise<CategorizeOutcome> {
  await requireAuth();
  if (!aiAvailable(readBudgetConfig())) return { ok: false, reason: "disabled" };
  const parsed = categorizeInput.safeParse(rows);
  if (!parsed.success) return { ok: false, reason: "rejected" };
  return suggestCategories(parsed.data);
}

/** C6: the closed period's recap, written once and cached (the Dashboard asks after it renders). */
export async function generateRecapAction(): Promise<{ ok: true; lines: string[]; period: string } | { ok: false; reason: string }> {
  await requireAuth();
  if (!aiAvailable(readBudgetConfig())) return { ok: false, reason: "disabled" };
  const context = await getAppContext();
  const facts = await loadRecapFacts(context);
  if (!facts) return { ok: false, reason: "no_data" };
  const result = await generateRecap(context);
  if (!result || !result.ok) return { ok: false, reason: result?.reason ?? "no_data" };
  return { ok: true, lines: result.data.lines, period: facts.period };
}

const checkinInput = z.object({
  periodKey: z.string().regex(/^\d{4}-\d{2}-[AB]$/),
  available: z.number().finite(),
  planned: z.record(z.string(), z.number().finite()),
});

/** C1: advice for Step 4's flexible budgets - a candidate per category with its reason; applied only by the owner's tap. */
export async function checkinAdviceAction(input: unknown): Promise<CheckinAdviceOutcome> {
  await requireAuth();
  if (!aiAvailable(readBudgetConfig())) return { ok: false, reason: "disabled" };
  const parsed = checkinInput.safeParse(input);
  const ref = parsed.success ? parsePeriodKey(parsed.data.periodKey) : null;
  if (!parsed.success || !ref) return { ok: false, reason: "rejected" };
  const context = await getAppContext();
  const facts = await loadCheckinAdviceFacts(context, ref, parsed.data.available, parsed.data.planned);
  if (!facts) return { ok: false, reason: "no_categories" };
  return getCheckinAdvice(facts);
}

/** C2: advice under an Afford verdict - which of the evaluated alternatives to take, and why. "Use this" only fills the form. */
export async function affordAdviceAction(payload: unknown): Promise<AffordAdviceOutcome> {
  await requireAuth();
  if (!aiAvailable(readBudgetConfig())) return { ok: false, reason: "disabled" };
  const parsed = affordInputSchema.safeParse(payload);
  if (!parsed.success) return { ok: false, reason: "rejected" };
  const [context, settings] = await Promise.all([getAppContext(), getSettings()]);
  const facts = await loadAffordAdviceFacts(parsed.data, {
    ...context,
    bufferPercent: settings.bufferPercent,
    bufferFloorAmount: num(settings.bufferFloorAmount),
    bufferFloorCurrency: settings.bufferFloorCurrency,
  });
  if (!facts) return { ok: false, reason: "not_evaluable" };
  return getAffordAdvice(facts);
}

/**
 * C3: reads an uploaded statement for one account and reconciles it. The
 * file is read into memory, sent to the model and dropped with the request:
 * nothing of it is written anywhere.
 */
export async function checkStatementAction(formData: FormData): Promise<StatementOutcome | { ok: false; reason: "too_large" | "wrong_type" }> {
  await requireAuth();
  if (!aiAvailable(readBudgetConfig())) return { ok: false, reason: "disabled" };
  const accountId = String(formData.get("accountId") ?? "");
  const file = formData.get("statement");
  if (!(file instanceof File) || !accountId) return { ok: false, reason: "wrong_type" };
  if (file.size > STATEMENT_MAX_BYTES) return { ok: false, reason: "too_large" };
  const name = file.name.toLowerCase();
  const isPdf = file.type === "application/pdf" || name.endsWith(".pdf");
  const isCsv = file.type === "text/csv" || name.endsWith(".csv") || name.endsWith(".txt");
  if (!isPdf && !isCsv) return { ok: false, reason: "wrong_type" };
  const bytes = Buffer.from(await file.arrayBuffer());
  const statement = isPdf ? ({ kind: "pdf", base64: bytes.toString("base64") } as const) : ({ kind: "csv", text: bytes.toString("utf8") } as const);
  return checkStatement(accountId, statement, await getAppContext());
}

const fixInput = z.object({ transactionId: z.string().min(1), accountId: z.string().min(1), bankAmount: z.number().finite().positive() });

/** C3's "Use the bank's amount": one row set to the statement's figure, on the owner's tap. */
export async function fixStatementAmountAction(input: unknown): Promise<{ ok: boolean }> {
  await requireAuth();
  const parsed = fixInput.safeParse(input);
  if (!parsed.success) return { ok: false };
  const result = await fixStatementAmount(parsed.data);
  if (result.ok) revalidateApp();
  return result;
}

const addInput = z.object({
  accountId: z.string().min(1),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  description: z.string().max(200),
  amount: z.number().finite().positive(),
  direction: z.enum(["debit", "credit"]),
  originalAmount: z.number().finite().positive().nullable(),
  originalCurrency: z.string().length(3).nullable(),
  categoryId: z.string().nullable(),
});

/** C3's "Add": a line missing in Cadence added as a manual entry, on the owner's tap. */
export async function addStatementRowAction(input: unknown): Promise<{ ok: boolean }> {
  await requireAuth();
  const parsed = addInput.safeParse(input);
  if (!parsed.success) return { ok: false };
  try {
    const result = await addStatementRow(parsed.data, getAppContext);
    if (result.ok) revalidateApp();
    return { ok: result.ok };
  } catch {
    return { ok: false };
  }
}

/** Part E: which subscriptions overlap or are worth a second look. Changes nothing; each line links to the item. */
export async function subscriptionAuditAction(): Promise<SubscriptionAuditOutcome> {
  await requireAuth();
  if (!aiAvailable(readBudgetConfig())) return { ok: false, reason: "disabled" };
  return getSubscriptionAudit(await getAppContext());
}

/** Part E: the next pay periods' pressure points, worded from the Recurring page's outlook. */
export async function outlookForecastAction(): Promise<OutlookForecastOutcome> {
  await requireAuth();
  if (!aiAvailable(readBudgetConfig())) return { ok: false, reason: "disabled" };
  const [context, settings] = await Promise.all([getAppContext(), getSettings()]);
  return getOutlookForecast({
    ...context,
    bufferPercent: settings.bufferPercent,
    bufferFloorAmount: num(settings.bufferFloorAmount),
    bufferFloorCurrency: settings.bufferFloorCurrency,
  });
}
