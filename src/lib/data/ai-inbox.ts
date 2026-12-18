/**
 * C4's loader: the day's Inbox wording, written by the daily cron
 * (refreshInboxWording, from /api/cron/recurring) in one call over every
 * current insight and cached by the insights' own facts. The Inbox page only
 * reads the cache (getInboxWording): if the insights changed since, the
 * cache misses and the page shows the deterministic text, as before.
 */
import { INBOX_SYSTEM, InboxWordingSchema, inboxContent, inboxFacts, usableInboxWording, validateInboxWording, type InboxWording } from "@/lib/ai/inbox";
import { formatDate } from "@/lib/date-format";
import { cachedResult, runStructured, type AiResult } from "@/lib/llm/client";

import type { Insight } from "@/lib/insights";

const WORDING_TTL_HOURS = 30;
/** More insights than this are worded in the order they come; the rest keep their own text. */
const MAX_WORDED = 30;

function keyFor(insights: readonly Insight[], language: "en" | "es", today: Date) {
  return { language, today: formatDate(today, language), items: inboxFacts(insights.slice(0, MAX_WORDED), language) };
}

export async function refreshInboxWording(insights: readonly Insight[], language: "en" | "es", today: Date): Promise<AiResult<InboxWording> | null> {
  if (insights.length === 0) return null;
  const key = keyFor(insights, language, today);
  return runStructured({
    feature: "inbox",
    tier: "fast",
    system: INBOX_SYSTEM,
    content: inboxContent(language, key.items, key.today),
    schema: InboxWordingSchema,
    maxTokens: 400 + key.items.length * 120,
    effort: "low",
    thinking: "off",
    validate: (answer) => validateInboxWording(answer, key.items),
    cache: { key, ttlHours: WORDING_TTL_HOURS },
  });
}

/** The cached wording for exactly these insights, as id -> {title, body} plus the order; null when there is none. */
export async function getInboxWording(
  insights: readonly Insight[],
  language: "en" | "es",
  today: Date,
): Promise<{ wording: Record<string, { title: string; body: string }>; order: string[] } | null> {
  if (insights.length === 0) return null;
  const key = keyFor(insights, language, today);
  const cached = await cachedResult({ feature: "inbox", tier: "fast", system: INBOX_SYSTEM, schema: InboxWordingSchema }, key);
  if (!cached) return null;
  const usable = usableInboxWording(cached, key.items);
  return { wording: Object.fromEntries(usable.map((item) => [item.id, { title: item.title, body: item.body }])), order: cached.order };
}
