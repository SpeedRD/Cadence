/**
 * Part E (added on my own) - the outlook forecast's loader: the Recurring
 * page's four-period outlook (loadPeriodOutlook, Afford's own projection)
 * as facts, the tightest period decided here, then one cached call to the
 * fast model. Reads only.
 */
import {
  OUTLOOK_FORECAST_SYSTEM,
  OutlookForecastSchema,
  outlookFacts,
  outlookForecastContent,
  validateOutlookForecast,
  type OutlookForecast,
  type OutlookForecastFacts,
} from "@/lib/ai/outlook-forecast";
import { runStructured, type AiFailReason } from "@/lib/llm/client";

import { loadPeriodOutlook, type AffordContext } from "@/lib/data/afford";

export function outlookForecastRequest(facts: OutlookForecastFacts) {
  return {
    feature: "outlook_forecast" as const,
    tier: "fast" as const,
    system: OUTLOOK_FORECAST_SYSTEM,
    content: outlookForecastContent(facts),
    schema: OutlookForecastSchema,
    maxTokens: 600,
    effort: "low" as const,
    thinking: "off" as const,
    validate: (answer: OutlookForecast) => validateOutlookForecast(answer, facts),
    cache: { key: facts, ttlHours: 20 },
  };
}

export type OutlookForecastOutcome = { ok: true; headline: string; points: string[] } | { ok: false; reason: AiFailReason | "no_outlook" };

export async function getOutlookForecast(context: AffordContext): Promise<OutlookForecastOutcome> {
  const facts = outlookFacts(await loadPeriodOutlook(context), context.language);
  if (!facts) return { ok: false, reason: "no_outlook" };
  const result = await runStructured(outlookForecastRequest(facts));
  return result.ok ? { ok: true, headline: result.data.headline, points: result.data.points } : { ok: false, reason: result.reason };
}
