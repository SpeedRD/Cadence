/**
 * The daily AI run, from /api/cron/recurring after posting: the Inbox's
 * wording for today's insights (C4), the closed period's recap (C6) and the
 * subscription review (fix 5, cached until the set of subscriptions
 * changes), each one cached call. With AI off, no key or the budget spent,
 * all are skipped and the app is exactly as before.
 */
import { getSettings } from "@/lib/auth";
import { aiAvailable, readBudgetConfig } from "@/lib/llm/budget";
import { num } from "@/lib/money";

import { refreshInboxWording } from "@/lib/data/ai-inbox";
import { generateRecap } from "@/lib/data/ai-recap";
import { getSubscriptionAudit } from "@/lib/data/ai-subscriptions";
import { getAppContext } from "@/lib/data/context";
import { collectInsights } from "@/lib/data/insights";

export async function runDailyAi(): Promise<{ skipped: true } | { inbox: string; recap: string; subscriptions: string }> {
  if (!aiAvailable(readBudgetConfig())) return { skipped: true };
  const [context, settings] = await Promise.all([getAppContext(), getSettings()]);
  const insights = await collectInsights({
    ...context,
    bufferPercent: settings.bufferPercent,
    bufferFloorAmount: num(settings.bufferFloorAmount),
    bufferFloorCurrency: settings.bufferFloorCurrency,
  });
  const [inbox, recap, subscriptions] = await Promise.all([
    refreshInboxWording(insights, context.language, context.today),
    generateRecap(context),
    getSubscriptionAudit(context),
  ]);
  const describe = (result: { ok: boolean; reason?: string; cached?: boolean } | null) =>
    !result ? "nothing to do" : result.ok ? (result.cached ? "cached" : "written") : `skipped: ${result.reason}`;
  return { inbox: describe(inbox), recap: describe(recap), subscriptions: subscriptions.ok ? "reviewed" : `skipped: ${subscriptions.reason}` };
}
