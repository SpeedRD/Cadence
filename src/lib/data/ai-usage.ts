/**
 * Settings' "AI this month" (B2): the spend ledger (AiUsage) for the current
 * calendar month, in total and per feature, against the monthly cap. Reads
 * only; the evaluation's rows ("eval:...") are left out, as the cap leaves
 * them out.
 */
import { readBudgetConfig } from "@/lib/llm/budget";
import { prisma } from "@/lib/prisma";

export interface AiUsageSummary {
  enabled: boolean;
  hasKey: boolean;
  capUsd: number;
  spentUsd: number;
  byFeature: { feature: string; costUsd: number; calls: number; skipped: number }[];
}

export async function getAiUsageSummary(now = new Date()): Promise<AiUsageSummary> {
  const config = readBudgetConfig();
  const from = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  let rows: { feature: string; ok: boolean; reason: string | null; _sum: { costUsd: unknown }; _count: { _all: number } }[] = [];
  try {
    const grouped = await prisma.aiUsage.groupBy({
      by: ["feature", "ok", "reason"],
      where: { createdAt: { gte: from }, NOT: { feature: { startsWith: "eval:" } } },
      _sum: { costUsd: true },
      _count: { _all: true },
    });
    rows = grouped.map((row) => ({ feature: row.feature, ok: row.ok, reason: row.reason, _sum: { costUsd: row._sum.costUsd }, _count: { _all: row._count._all } }));
  } catch {
    // The ledger table does not exist until the migration is applied.
  }
  const features = new Map<string, { feature: string; costUsd: number; calls: number; skipped: number }>();
  for (const row of rows) {
    const entry = features.get(row.feature) ?? { feature: row.feature, costUsd: 0, calls: 0, skipped: 0 };
    entry.costUsd += Number(row._sum.costUsd ?? 0);
    const skipped = !row.ok && (row.reason === "budget_month" || row.reason === "budget_day");
    if (skipped) entry.skipped += row._count._all;
    else entry.calls += row._count._all;
    features.set(row.feature, entry);
  }
  const byFeature = [...features.values()].sort((a, b) => b.costUsd - a.costUsd || a.feature.localeCompare(b.feature));
  return {
    enabled: config.enabled,
    hasKey: config.hasKey,
    capUsd: config.monthlyUsd,
    spentUsd: byFeature.reduce((sum, entry) => sum + entry.costUsd, 0),
    byFeature,
  };
}
