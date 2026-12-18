/**
 * Part E (added on my own) - the subscription review's loader: the owner's
 * active subscriptions (not plans recorded from Afford) with what each costs
 * a month in the display currency, its category, how long it has been
 * tracked and any price change the Inbox's signals saw; then one cached call
 * to the fast model. Reads only.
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
import { runStructured, type AiFailReason } from "@/lib/llm/client";
import { num, round2 } from "@/lib/money";
import { prisma } from "@/lib/prisma";

import { loadSpendingSignals } from "@/lib/data/spending-signals";

import type { AppContext } from "@/lib/data/context";

export async function loadSubscriptionAuditFacts(context: AppContext): Promise<SubscriptionAuditFacts | null> {
  const [items, signals] = await Promise.all([
    prisma.recurringItem.findMany({
      where: { active: true, kind: "SUBSCRIPTION", fromAfford: false },
      orderBy: { name: "asc" },
      select: { id: true, name: true, amount: true, currency: true, frequency: true, createdAt: true, category: { select: { name: true } } },
    }),
    loadSpendingSignals(context).catch(() => null),
  ]);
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

export type SubscriptionAuditOutcome =
  | { ok: true; summary: string; overlaps: { kind: string; why: string; items: { id: string; name: string }[] }[]; review: { id: string; name: string; why: string }[] }
  | { ok: false; reason: AiFailReason | "too_few" };

export function subscriptionAuditRequest(facts: SubscriptionAuditFacts) {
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
    cache: { key: facts, ttlHours: 24 * 7 },
  };
}

export async function getSubscriptionAudit(context: AppContext): Promise<SubscriptionAuditOutcome> {
  const facts = await loadSubscriptionAuditFacts(context);
  if (!facts) return { ok: false, reason: "too_few" };
  const result = await runStructured(subscriptionAuditRequest(facts));
  if (!result.ok) return { ok: false, reason: result.reason };
  const nameOf = new Map(facts.items.map((item) => [item.id, item.name]));
  return {
    ok: true,
    summary: result.data.summary,
    overlaps: result.data.overlaps.map((group) => ({ kind: group.kind, why: group.why, items: group.itemIds.map((id) => ({ id, name: nameOf.get(id) ?? "" })) })),
    review: result.data.review.map((item) => ({ id: item.itemId, name: nameOf.get(item.itemId) ?? "", why: item.why })),
  };
}
