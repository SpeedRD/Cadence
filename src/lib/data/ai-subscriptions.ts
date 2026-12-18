/**
 * Part E - the subscription review's loader: the owner's subscriptions -
 * only subscriptions (isSubscriptionItem in src/lib/subscription-kind.ts:
 * never an installment plan, a plan recorded from Afford, a transfer to a
 * person, a bank fee or a tax), paused ones included as context - with what
 * each costs a month in the display currency, its category, how long it has
 * been tracked, whether a paused one still charged, and any price change
 * the Inbox's signals saw; plus the untracked subscriptions recurring-pattern
 * detection found (findRecurringSuggestions, RecurringCandidate.subscription);
 * then one call to the fast model. Automatic (fix 5): the daily AI step asks
 * for it, and so does the Recurring page once when the subscriptions or the
 * untracked list changed since. The answer is cached under both lists and
 * the language, so it is reused until either changes; rendering a page only
 * ever reads that cache. Reads only.
 */
import {
  MONTHLY_FACTOR,
  SUBSCRIPTION_AUDIT_SYSTEM,
  dropEmptyReviews,
  SubscriptionAuditSchema,
  subscriptionAuditContent,
  validateSubscriptionAudit,
  type SubscriptionAudit,
  type SubscriptionAuditFacts,
} from "@/lib/ai/subscription-audit";
import { convert } from "@/lib/currency";
import { addDays, toISODate } from "@/lib/date";
import { cleanMerchantKey } from "@/lib/import-grouping";
import { aiAvailable, readBudgetConfig, type AiBudgetConfig } from "@/lib/llm/budget";
import { cachedResult, runStructured, type AiFailReason } from "@/lib/llm/client";
import { num, round2 } from "@/lib/money";
import { prisma } from "@/lib/prisma";
import { recurringItemHref, untrackedSubscriptionAnchor, untrackedSubscriptionHref } from "@/lib/recurring-anchor";
import { isSubscriptionItem } from "@/lib/subscription-kind";

import { findRecurringSuggestions } from "@/lib/data/recurring-suggestions";
import { loadSpendingSignals } from "@/lib/data/spending-signals";

import type { AppContext } from "@/lib/data/context";
import type { RecurringSuggestion } from "@/lib/recurring-detection";

/**
 * The subscriptions the review reads: kind SUBSCRIPTION with no payment
 * count, not recorded from Afford, and a subscription by category or name
 * (isSubscriptionItem) - active and paused alike.
 */
export async function loadReviewedSubscriptions() {
  const rows = await prisma.recurringItem.findMany({
    where: { kind: "SUBSCRIPTION", fromAfford: false, remainingOccurrences: null },
    orderBy: { name: "asc" },
    select: {
      id: true,
      name: true,
      note: true,
      kind: true,
      amount: true,
      currency: true,
      frequency: true,
      active: true,
      fromAfford: true,
      remainingOccurrences: true,
      isTaxedTransfer: true,
      createdAt: true,
      updatedAt: true,
      category: { select: { name: true } },
    },
  });
  return rows.filter((row) => isSubscriptionItem({ ...row, categoryName: row.category?.name ?? null }));
}

type ReviewedSubscription = Awaited<ReturnType<typeof loadReviewedSubscriptions>>[number];

/** The untracked subscriptions: the detector's suggestions that are subscriptions. */
export function untrackedSubscriptions(suggestions: readonly RecurringSuggestion[]): RecurringSuggestion[] {
  return suggestions.filter((suggestion) => suggestion.subscription);
}

/**
 * What the review is cached under: each subscription's name, amount,
 * currency, cadence and whether it is paused, and each untracked
 * subscription's identity, cadence and typical amount (whole units, so the
 * peso figure of a dollar charge moving with the rate does not ask again),
 * in a fixed order, with the language. A new, edited, paused or removed
 * subscription, or an untracked one found, tracked or dismissed, changes it;
 * the day, the rates and how long each has run do not.
 */
export function subscriptionSetKey(
  items: ReadonlyArray<{ name: string; amount: unknown; currency: string; frequency: string; active?: boolean }>,
  language: string,
  untracked: ReadonlyArray<Pick<RecurringSuggestion, "accountId" | "merchantKey" | "cadence" | "currency" | "typicalAmount">> = [],
) {
  return {
    language,
    set: items
      .map((item) => ({ name: item.name, amount: num(item.amount as Parameters<typeof num>[0]), currency: item.currency, frequency: item.frequency, paused: item.active === false }))
      .sort((a, b) => a.name.localeCompare(b.name) || a.amount - b.amount || a.currency.localeCompare(b.currency) || a.frequency.localeCompare(b.frequency)),
    untracked: untracked
      .map((item) => ({ key: `${item.accountId}:${item.merchantKey}`, cadence: item.cadence, currency: item.currency, typical: Math.round(item.typicalAmount) }))
      .sort((a, b) => a.key.localeCompare(b.key)),
  };
}

/** How long a review stays cached: until the lists change in practice (a year). */
const REVIEW_TTL_HOURS = 24 * 365;

/** How far back a paused subscription's merchant is looked for charges. */
const PAUSED_CHARGE_LOOKBACK_DAYS = 62;

function normalized(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "");
}

/**
 * For each paused subscription, the latest organic charge whose merchant
 * matches its name (or the merchant its note names) dated after it was last
 * changed - the pause - within the last two months: "paused but still
 * charging". The same containment rule detection's isTracked uses.
 */
async function chargesWhilePaused(items: readonly ReviewedSubscription[], today: Date): Promise<Map<string, string>> {
  const paused = items.filter((item) => !item.active);
  const found = new Map<string, string>();
  if (paused.length === 0) return found;
  const charges = await prisma.transaction.findMany({
    where: { type: "EXPENSE", source: { in: ["MANUAL", "CSV"] }, note: { not: null }, date: { gte: addDays(today, -PAUSED_CHARGE_LOOKBACK_DAYS) } },
    select: { date: true, note: true },
    orderBy: { date: "desc" },
  });
  for (const item of paused) {
    const keys = [normalized(item.name), item.note ? normalized(cleanMerchantKey(item.note)) : ""].filter((key) => key.length >= 3);
    const hit = charges.find((charge) => {
      if (charge.date.getTime() <= item.updatedAt.getTime()) return false;
      const merchant = normalized(cleanMerchantKey(charge.note as string));
      return merchant.length >= 3 && keys.some((key) => merchant.includes(key) || key.includes(merchant));
    });
    if (hit) found.set(item.id, toISODate(hit.date));
  }
  return found;
}

/** The untracked ids the facts use ("u1", "u2"...), in the detector's order. */
function untrackedIds(untracked: readonly RecurringSuggestion[]): Map<string, RecurringSuggestion> {
  return new Map(untracked.map((suggestion, index) => [`u${index + 1}`, suggestion]));
}

export async function loadSubscriptionAuditFacts(
  context: AppContext,
  loaded?: { items?: ReviewedSubscription[]; untracked?: RecurringSuggestion[] },
): Promise<SubscriptionAuditFacts | null> {
  const [items, untracked, signals] = await Promise.all([
    loaded?.items ?? loadReviewedSubscriptions(),
    loaded?.untracked ?? findRecurringSuggestions(context).then(untrackedSubscriptions),
    loadSpendingSignals(context).catch(() => null),
  ]);
  if (items.length + untracked.length < 2) return null;
  const whilePaused = await chargesWhilePaused(items, context.today);
  const facts = items.map((item) => {
    const monthly = round2(convert(num(item.amount) * (MONTHLY_FACTOR[item.frequency] ?? 1), item.currency, context.displayCurrency, context.rates));
    const change = signals?.price.find((price) => price.itemId === item.id) ?? null;
    return {
      id: item.id,
      name: item.name,
      monthly,
      frequency: item.frequency,
      category: item.category?.name ?? null,
      months: Math.max(0, Math.round((context.today.getTime() - item.createdAt.getTime()) / (30.44 * 86_400_000))),
      priceChange: change ? { previous: change.previous, latest: change.latest, currency: change.currency } : null,
      paused: !item.active,
      chargedWhilePaused: whilePaused.get(item.id) ?? null,
    };
  });
  return {
    language: context.language,
    currency: context.displayCurrency,
    monthlyTotal: round2(facts.filter((item) => !item.paused).reduce((sum, item) => sum + item.monthly, 0)),
    items: facts,
    untracked: [...untrackedIds(untracked).entries()].map(([id, suggestion]) => ({
      id,
      name: suggestion.name,
      frequency: suggestion.cadence,
      typical: suggestion.typicalAmount,
      currency: suggestion.currency,
      monthly: round2(suggestion.typicalDisplayAmount * (MONTHLY_FACTOR[suggestion.cadence] ?? 1)),
      lastCharge: toISODate(suggestion.occurrences[suggestion.occurrences.length - 1].date),
      nextExpected: toISODate(suggestion.nextDates.reduce((soonest, date) => (date.getTime() < soonest.getTime() ? date : soonest))),
      charges: suggestion.occurrences.length,
    })),
  };
}

/** One subscription a finding names, with where its row is on Recurring. */
export interface ReviewedRef {
  /** The item's id, or the untracked row's anchor (no colons or commas: an Inbox dismissal key part). */
  id: string;
  name: string;
  href: string;
}

/** A review as the screens show it: the model's text with each id resolved to its name and row. */
export interface SubscriptionReview {
  summary: string;
  overlaps: { kind: string; why: string; items: ReviewedRef[] }[];
  review: { id: string; name: string; why: string }[];
  /** The model's line for each untracked subscription, in its order, keyed `accountId:merchantKey` like the suggestion. */
  untracked: { key: string; why: string }[];
}

export type SubscriptionAuditOutcome = ({ ok: true } & SubscriptionReview) | { ok: false; reason: AiFailReason | "too_few" };

function reviewFrom(answer: SubscriptionAudit, items: ReadonlyArray<{ id: string; name: string }>, untracked: readonly RecurringSuggestion[]): SubscriptionReview {
  const nameOf = new Map(items.map((item) => [item.id, item.name]));
  const byU = untrackedIds(untracked);
  const ref = (id: string): ReviewedRef => {
    const suggestion = byU.get(id);
    return suggestion
      ? { id: untrackedSubscriptionAnchor(suggestion.accountId, suggestion.merchantKey), name: suggestion.name, href: untrackedSubscriptionHref(suggestion.accountId, suggestion.merchantKey) }
      : { id, name: nameOf.get(id) ?? "", href: recurringItemHref(id) };
  };
  return {
    summary: answer.summary,
    overlaps: answer.overlaps.map((group) => ({ kind: group.kind, why: group.why, items: group.itemIds.map(ref) })),
    review: answer.review.map((item) => ({ id: item.itemId, name: nameOf.get(item.itemId) ?? "", why: item.why })),
    untracked: answer.untracked.flatMap((item) => {
      const suggestion = byU.get(item.id);
      return suggestion ? [{ key: `${suggestion.accountId}:${suggestion.merchantKey}`, why: item.why }] : [];
    }),
  };
}

export function subscriptionAuditRequest(facts: SubscriptionAuditFacts, key: unknown) {
  return {
    feature: "subscription_audit" as const,
    tier: "fast" as const,
    system: SUBSCRIPTION_AUDIT_SYSTEM,
    content: subscriptionAuditContent(facts),
    schema: SubscriptionAuditSchema,
    maxTokens: 1100,
    effort: "low" as const,
    thinking: "off" as const,
    validate: (answer: SubscriptionAudit) => validateSubscriptionAudit(answer, facts),
    refine: (answer: SubscriptionAudit) => dropEmptyReviews(answer, facts),
    cache: { key, ttlHours: REVIEW_TTL_HOURS },
  };
}

/**
 * The review, asked (or its cached answer reused) - the daily AI step, and
 * the Recurring page's one request after the lists changed. Nothing is
 * loaded or asked while AI is off or the key is missing, or with fewer than
 * two subscriptions and untracked ones together.
 */
export async function getSubscriptionAudit(context: AppContext, config: AiBudgetConfig = readBudgetConfig()): Promise<SubscriptionAuditOutcome> {
  if (!aiAvailable(config)) return { ok: false, reason: config.enabled ? "no_key" : "disabled" };
  const [items, untracked] = await Promise.all([loadReviewedSubscriptions(), findRecurringSuggestions(context).then(untrackedSubscriptions)]);
  if (items.length + untracked.length < 2) return { ok: false, reason: "too_few" };
  const facts = await loadSubscriptionAuditFacts(context, { items, untracked });
  if (!facts) return { ok: false, reason: "too_few" };
  const result = await runStructured({ ...subscriptionAuditRequest(facts, subscriptionSetKey(items, context.language, untracked)), config });
  if (!result.ok) return { ok: false, reason: result.reason };
  return { ok: true, ...reviewFrom(result.data, items, untracked) };
}

/**
 * What a page shows without asking anything (fix 5): the review cached for
 * today's subscriptions and untracked list ("ready"); "missing" when they
 * have no review yet (the card then asks once); "too_few" under two in all;
 * "off" while AI is off or the key is missing. Reads the cache only:
 * rendering never calls the API. `suggestions` is the caller's own
 * detection run (findRecurringSuggestions - the Recurring page's, the
 * Inbox's), so detection is not run twice.
 */
export type SubscriptionReviewState =
  | { status: "ready"; review: SubscriptionReview }
  | { status: "missing" | "too_few" | "off" };

export async function subscriptionReviewState(
  language: AppContext["language"],
  config: AiBudgetConfig,
  suggestions: readonly RecurringSuggestion[],
): Promise<SubscriptionReviewState> {
  if (!aiAvailable(config)) return { status: "off" };
  const items = await loadReviewedSubscriptions();
  const untracked = untrackedSubscriptions(suggestions);
  if (items.length + untracked.length < 2) return { status: "too_few" };
  const answer = await cachedResult(
    { feature: "subscription_audit", tier: "fast", system: SUBSCRIPTION_AUDIT_SYSTEM, schema: SubscriptionAuditSchema },
    subscriptionSetKey(items, language, untracked),
  );
  if (!answer) return { status: "missing" };
  // A cached review naming an item or untracked id no longer there cannot be shown as is.
  const ids = new Set([...items.map((item) => item.id), ...untrackedIds(untracked).keys()]);
  if (answer.overlaps.some((group) => group.itemIds.some((id) => !ids.has(id))) || answer.review.some((item) => !ids.has(item.itemId)) || answer.untracked.some((item) => !ids.has(item.id))) {
    return { status: "missing" };
  }
  return { status: "ready", review: reviewFrom(answer, items, untracked) };
}
