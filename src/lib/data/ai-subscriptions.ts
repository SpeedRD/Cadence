/**
 * Part E - the subscription review's loader: the owner's active
 * subscriptions (not plans recorded from Afford) with what each costs a
 * month in the display currency, its category, how long it has been tracked
 * and any price change the Inbox's signals saw; then one call to the fast
 * model. Automatic (fix 5): the daily AI step asks for it, and so does the
 * Recurring page once when the set of subscriptions has changed since. The
 * answer is cached under the set itself (each active subscription's name,
 * amount, currency and cadence) and the language, so it is reused until the
 * set changes; rendering a page only ever reads that cache. Reads only.
 */
import {
  MONTHLY_FACTOR,
  SUBSCRIPTION_AUDIT_SYSTEM,
  SubscriptionAuditSchema,
  subscriptionAuditContent,
  validateSubscriptionAudit,
  type SubscriptionAudit,
  type SubscriptionAuditFacts,
} from "@/lib/ai/subscription-audit";
import { convert } from "@/lib/currency";
import { aiAvailable, readBudgetConfig, type AiBudgetConfig } from "@/lib/llm/budget";
import { cachedResult, runStructured, type AiFailReason } from "@/lib/llm/client";
import { num, round2 } from "@/lib/money";
import { prisma } from "@/lib/prisma";

import { loadSpendingSignals } from "@/lib/data/spending-signals";

import type { AppContext } from "@/lib/data/context";

/** The subscriptions the review reads: active, kind SUBSCRIPTION, not a plan recorded from Afford. */
async function loadReviewedSubscriptions() {
  return prisma.recurringItem.findMany({
    where: { active: true, kind: "SUBSCRIPTION", fromAfford: false },
    orderBy: { name: "asc" },
    select: { id: true, name: true, amount: true, currency: true, frequency: true, createdAt: true, category: { select: { name: true } } },
  });
}

/**
 * What the review is cached under: the set of active subscriptions - each
 * one's name, amount, currency and cadence, in a fixed order - and the
 * language. A new, edited, paused or removed subscription changes it; the
 * day, the rates and how long each has run do not.
 */
export function subscriptionSetKey(
  items: ReadonlyArray<{ name: string; amount: unknown; currency: string; frequency: string }>,
  language: string,
) {
  return {
    language,
    set: items
      .map((item) => ({ name: item.name, amount: num(item.amount as Parameters<typeof num>[0]), currency: item.currency, frequency: item.frequency }))
      .sort((a, b) => a.name.localeCompare(b.name) || a.amount - b.amount || a.currency.localeCompare(b.currency) || a.frequency.localeCompare(b.frequency)),
  };
}

/** How long a review stays cached: until the set changes in practice (a year). */
const REVIEW_TTL_HOURS = 24 * 365;

export async function loadSubscriptionAuditFacts(context: AppContext): Promise<SubscriptionAuditFacts | null> {
  const [items, signals] = await Promise.all([loadReviewedSubscriptions(), loadSpendingSignals(context).catch(() => null)]);
  if (items.length < 2) return null;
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
    };
  });
  return {
    language: context.language,
    currency: context.displayCurrency,
    monthlyTotal: round2(facts.reduce((sum, item) => sum + item.monthly, 0)),
    items: facts,
  };
}

/** A review as the screens show it: the model's text with each item id resolved to its name. */
export interface SubscriptionReview {
  summary: string;
  overlaps: { kind: string; why: string; items: { id: string; name: string }[] }[];
  review: { id: string; name: string; why: string }[];
}

export type SubscriptionAuditOutcome = ({ ok: true } & SubscriptionReview) | { ok: false; reason: AiFailReason | "too_few" };

function reviewFrom(answer: SubscriptionAudit, items: ReadonlyArray<{ id: string; name: string }>): SubscriptionReview {
  const nameOf = new Map(items.map((item) => [item.id, item.name]));
  return {
    summary: answer.summary,
    overlaps: answer.overlaps.map((group) => ({ kind: group.kind, why: group.why, items: group.itemIds.map((id) => ({ id, name: nameOf.get(id) ?? "" })) })),
    review: answer.review.map((item) => ({ id: item.itemId, name: nameOf.get(item.itemId) ?? "", why: item.why })),
  };
}

export function subscriptionAuditRequest(facts: SubscriptionAuditFacts, key: unknown) {
  return {
    feature: "subscription_audit" as const,
    tier: "fast" as const,
    system: SUBSCRIPTION_AUDIT_SYSTEM,
    content: subscriptionAuditContent(facts),
    schema: SubscriptionAuditSchema,
    maxTokens: 900,
    effort: "low" as const,
    thinking: "off" as const,
    validate: (answer: SubscriptionAudit) => validateSubscriptionAudit(answer, facts),
    cache: { key, ttlHours: REVIEW_TTL_HOURS },
  };
}

/**
 * The review, asked (or its cached answer reused) - the daily AI step, and
 * the Recurring page's one request after the set changed. Nothing is loaded
 * or asked while AI is off or the key is missing.
 */
export async function getSubscriptionAudit(context: AppContext, config: AiBudgetConfig = readBudgetConfig()): Promise<SubscriptionAuditOutcome> {
  if (!aiAvailable(config)) return { ok: false, reason: config.enabled ? "no_key" : "disabled" };
  const items = await loadReviewedSubscriptions();
  if (items.length < 2) return { ok: false, reason: "too_few" };
  const facts = await loadSubscriptionAuditFacts(context);
  if (!facts) return { ok: false, reason: "too_few" };
  const result = await runStructured({ ...subscriptionAuditRequest(facts, subscriptionSetKey(items, context.language)), config });
  if (!result.ok) return { ok: false, reason: result.reason };
  return { ok: true, ...reviewFrom(result.data, items) };
}

/**
 * What a page shows without asking anything (fix 5): the review cached for
 * today's set of subscriptions ("ready"); "missing" when the set has no
 * review yet (a new or edited subscription - the card then asks once);
 * "too_few" under two subscriptions; "off" while AI is off or the key is
 * missing. Reads the cache only: rendering never calls the API.
 */
export type SubscriptionReviewState =
  | { status: "ready"; review: SubscriptionReview }
  | { status: "missing" | "too_few" | "off" };

export async function subscriptionReviewState(
  language: AppContext["language"],
  config: AiBudgetConfig = readBudgetConfig(),
): Promise<SubscriptionReviewState> {
  if (!aiAvailable(config)) return { status: "off" };
  const items = await loadReviewedSubscriptions();
  if (items.length < 2) return { status: "too_few" };
  const answer = await cachedResult("subscription_audit", "fast", subscriptionSetKey(items, language), SubscriptionAuditSchema);
  if (!answer) return { status: "missing" };
  // A cached review naming an item no longer in the set cannot be shown as is.
  const ids = new Set(items.map((item) => item.id));
  if (answer.overlaps.some((group) => group.itemIds.some((id) => !ids.has(id))) || answer.review.some((item) => !ids.has(item.itemId))) {
    return { status: "missing" };
  }
  return { status: "ready", review: reviewFrom(answer, items) };
}
