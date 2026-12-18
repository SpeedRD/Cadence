/**
 * The one way Cadence calls Claude (B1). Every feature goes through
 * runStructured():
 *
 *   1. the result cache - a validated answer for the same inputs is reused
 *      (AiResultCache, keyed by resultCacheHash: the feature, the model, the
 *      caller's key and a hash of the system prompt and the output schema, so
 *      a rewritten prompt or schema misses the old answers), so the same screen
 *      never pays twice;
 *   2. the budget gate (src/lib/llm/budget.ts) - the kill switch, the key, the
 *      monthly cap and the feature's daily cap, checked against the call's
 *      worst case before it is made;
 *   3. one Messages API call on the model registry's tier (src/lib/llm/pricing.ts),
 *      with the stable system prompt marked for prompt caching, effort set
 *      explicitly, a timeout and one retry;
 *   4. structured output (a zod schema), parsed and validated here - then the
 *      feature's own check (the guardrails: numbers only from the facts);
 *   5. the ledger (AiUsage): tokens, cost and outcome, skips included.
 *
 * The result is always { ok: true, data } or { ok: false, reason }: nothing
 * throws to the caller, so every feature falls back to what the app did
 * before AI. The AI never writes: callers show the result as a suggestion
 * and apply it only on the owner's tap.
 */
import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import type { z } from "zod";

import { gate, readBudgetConfig, type AiBudgetConfig, type AiFeature, type SkipReason } from "@/lib/llm/budget";
import { UNTRUSTED_DATA_RULE, inputHash, tidyStrings } from "@/lib/llm/guardrails";
import { MODELS, costUsd, worstCaseUsd, type ModelId, type ModelTier, type TokenUsage } from "@/lib/llm/pricing";
import { prisma } from "@/lib/prisma";

export type AiFailReason =
  | SkipReason
  | "refusal"
  | "invalid_output"
  | "numbers_rejected"
  | "rejected"
  | "timeout"
  | "error";

export type AiResult<T> =
  | { ok: true; data: T; cached: boolean; costUsd: number; model: ModelId }
  | { ok: false; reason: AiFailReason; detail?: string; costUsd: number };

export interface StructuredRequest<T> {
  feature: AiFeature;
  tier: ModelTier;
  /** The stable instructions: identical across calls of the feature, so the API caches them. */
  system: string;
  /** The per-call content: facts as JSON, untrusted blocks, a document. */
  content: Anthropic.ContentBlockParam[] | string;
  schema: z.ZodType<T>;
  maxTokens: number;
  /** Defaults to "low": every feature here is extraction, wording or a short recommendation. */
  effort?: "low" | "medium" | "high";
  /** "off" asks the model to answer without thinking first (Haiku: disabled; Sonnet: between_tools). Defaults to adaptive. */
  thinking?: "adaptive" | "off";
  /** Abandon the call after this long; default 30 s (60 s for a document). */
  timeoutMs?: number;
  /**
   * The answer's own check after it parses - the guardrails (validateNumbers)
   * and any feature rule. Returns why it is rejected, or null to accept. A
   * rejected answer is dropped and logged, never shown.
   */
  validate?: (data: T) => string | null;
  /**
   * After the answer is accepted and before it is cached or returned: drops
   * parts that say nothing (the subscription review's empty "second look"
   * entries). Must only remove, never add or reword.
   */
  refine?: (data: T) => T;
  /** Cache the validated answer under the hash of `key` for `ttlHours` (default 24). Omit to never cache. */
  cache?: { key: unknown; ttlHours?: number };
  /** A rough prompt size in tokens for the worst-case gate; estimated from the content when absent. */
  promptTokens?: number;
  /**
   * The overnight evaluation's own ledger and gate: its rows are written as
   * "eval:<feature>" and its spend is checked by `gate` instead of the
   * monthly/daily caps (scripts/ai-eval.ts).
   */
  evaluation?: { gate: (worstCase: number) => Promise<boolean> };
  /** For tests and the evaluation: the configuration instead of process.env's. */
  config?: AiBudgetConfig;
}

let client: Anthropic | null = null;
function anthropic(): Anthropic {
  // fetch is looked up at each call, not captured once: the harness replaces
  // globalThis.fetch with its stub after the client may already exist.
  if (!client) client = new Anthropic({ maxRetries: 1, fetch: (input, init) => globalThis.fetch(input, init) });
  return client;
}

/** About four characters per token, rounded up, plus room for the system prompt and schema. */
function estimateTokens(system: string, content: StructuredRequest<unknown>["content"]): number {
  const text =
    typeof content === "string"
      ? content
      : content
          .map((block) => {
            if (block.type === "text") return block.text;
            if (block.type === "document" && block.source.type === "base64") return "x".repeat(block.source.data.length);
            if (block.type === "document" && block.source.type === "text") return block.source.data;
            return "";
          })
          .join("\n");
  return Math.ceil((system.length + text.length) / 3) + 600;
}

function monthStart(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

function dayStart(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

/** Every feature's ledger cost since the start of this month and `feature`'s since the start of today (UTC), evaluation rows excluded. */
export async function ledgerSpent(feature: string, now = new Date()): Promise<{ month: number; today: number }> {
  const [month, today] = await Promise.all([
    prisma.aiUsage.aggregate({ _sum: { costUsd: true }, where: { createdAt: { gte: monthStart(now) }, NOT: { feature: { startsWith: "eval:" } } } }),
    prisma.aiUsage.aggregate({ _sum: { costUsd: true }, where: { createdAt: { gte: dayStart(now) }, feature } }),
  ]);
  return { month: Number(month._sum.costUsd ?? 0), today: Number(today._sum.costUsd ?? 0) };
}

async function record(entry: { feature: string; model: string; usage?: TokenUsage; cost: number; ok: boolean; reason?: string }): Promise<void> {
  try {
    await prisma.aiUsage.create({
      data: {
        feature: entry.feature,
        model: entry.model,
        inputTokens: entry.usage?.inputTokens ?? 0,
        outputTokens: entry.usage?.outputTokens ?? 0,
        cacheReadTokens: entry.usage?.cacheReadTokens ?? 0,
        cacheWriteTokens: entry.usage?.cacheWriteTokens ?? 0,
        costUsd: entry.cost,
        ok: entry.ok,
        reason: entry.reason ?? null,
      },
    });
  } catch {
    // The ledger is bookkeeping: a failed write must not turn a good answer into an error.
  }
}

function thinkingFor(model: ModelId, thinking: "adaptive" | "off"): Anthropic.MessageCreateParams["thinking"] {
  if (thinking === "adaptive") return { type: "adaptive" };
  // Sonnet 5.5 turns up-front thinking off with "between_tools" (the SDK's
  // types predate it); Haiku 5.5 accepts "disabled" at high effort or below.
  return model === MODELS.reasoning
    ? ({ type: "between_tools" } as unknown as Anthropic.MessageCreateParams["thinking"])
    : { type: "disabled" };
}

/** What identifies a feature's request apart from its per-call key: the same for runStructured and cachedResult. */
export type CacheIdentity<T> = Pick<StructuredRequest<T>, "feature" | "tier" | "system" | "schema">;

/** The JSON schema the API is sent for `schema` (the same conversion runStructured uses). */
function outputFormat<T>(schema: z.ZodType<T>) {
  return zodOutputFormat(schema as z.ZodType<T> & Parameters<typeof zodOutputFormat>[0]);
}

/**
 * The AiResultCache key: the feature, the model, a hash of the prompt as sent
 * (the system prompt with the untrusted-data rule) and of the output schema,
 * and the caller's key. Any change to the prompt or the schema misses the
 * answers cached before it; those rows simply expire.
 */
export function resultCacheHash<T>(identity: CacheIdentity<T>, key: unknown): string {
  return inputHash({
    feature: identity.feature,
    model: MODELS[identity.tier],
    prompt: inputHash(`${identity.system}\n\n${UNTRUSTED_DATA_RULE}`),
    schema: inputHash(outputFormat(identity.schema).schema),
    key,
  });
}

/** One structured call through every step above. Never throws. */
export async function runStructured<T>(request: StructuredRequest<T>): Promise<AiResult<T>> {
  const model = MODELS[request.tier];
  const ledgerFeature = request.evaluation ? `eval:${request.feature}` : request.feature;
  const hash = request.cache ? resultCacheHash(request, request.cache.key) : null;

  try {
    if (hash && !request.evaluation) {
      const hit = await prisma.aiResultCache.findUnique({ where: { feature_inputHash: { feature: request.feature, inputHash: hash } } });
      if (hit && (!hit.expiresAt || hit.expiresAt.getTime() > Date.now())) {
        const parsed = request.schema.safeParse(hit.result);
        if (parsed.success) return { ok: true, data: parsed.data, cached: true, costUsd: 0, model };
      }
    }
  } catch {
    // No cache table yet (the migration not applied) or a read error: call as if nothing was cached.
  }

  const config = request.config ?? readBudgetConfig();
  const promptTokens = request.promptTokens ?? estimateTokens(request.system, request.content);
  const worstCase = worstCaseUsd(model, promptTokens, request.maxTokens);
  if (request.evaluation) {
    if (!config.hasKey) return { ok: false, reason: "no_key", costUsd: 0 };
    if (!(await request.evaluation.gate(worstCase))) {
      await record({ feature: ledgerFeature, model, cost: 0, ok: false, reason: "budget_month" });
      return { ok: false, reason: "budget_month", costUsd: 0 };
    }
  } else {
    let spent = { month: 0, today: 0 };
    try {
      spent = await ledgerSpent(request.feature);
    } catch {
      // Without a ledger the caps cannot be checked: refuse rather than spend blind.
      return { ok: false, reason: "budget_month", detail: "ledger unavailable", costUsd: 0 };
    }
    const allowed = gate(config, request.feature, spent, worstCase);
    if (!allowed.allowed) {
      // A skip for the switch or a missing key is the normal state of an
      // install without AI: not worth a ledger row every request.
      if (allowed.reason === "budget_month" || allowed.reason === "budget_day") {
        await record({ feature: ledgerFeature, model, cost: 0, ok: false, reason: allowed.reason });
      }
      return { ok: false, reason: allowed.reason, costUsd: 0 };
    }
  }

  const format = outputFormat(request.schema);
  let response: Anthropic.Message;
  try {
    response = await anthropic().messages.create(
      {
        model,
        max_tokens: request.maxTokens,
        thinking: thinkingFor(model, request.thinking ?? "adaptive"),
        output_config: { effort: request.effort ?? "low", format: { type: "json_schema", schema: format.schema } },
        system: [{ type: "text", text: `${request.system}\n\n${UNTRUSTED_DATA_RULE}`, cache_control: { type: "ephemeral" } }],
        messages: [{ role: "user", content: request.content }],
      },
      { timeout: request.timeoutMs ?? (typeof request.content !== "string" && request.content.some((block) => block.type === "document") ? 60_000 : 30_000) },
    );
  } catch (error) {
    const reason: AiFailReason = error instanceof Anthropic.APIConnectionTimeoutError ? "timeout" : "error";
    await record({ feature: ledgerFeature, model, cost: 0, ok: false, reason });
    return { ok: false, reason, detail: error instanceof Error ? error.message : String(error), costUsd: 0 };
  }

  const usage: TokenUsage = {
    inputTokens: response.usage.input_tokens ?? 0,
    outputTokens: response.usage.output_tokens ?? 0,
    cacheReadTokens: response.usage.cache_read_input_tokens ?? 0,
    cacheWriteTokens: response.usage.cache_creation_input_tokens ?? 0,
  };
  const cost = costUsd(model, usage);
  const fail = async (reason: AiFailReason, detail?: string): Promise<AiResult<T>> => {
    await record({ feature: ledgerFeature, model, usage, cost, ok: false, reason });
    return { ok: false, reason, detail, costUsd: cost };
  };

  if (response.stop_reason === "refusal") return fail("refusal");
  if (response.stop_reason === "max_tokens") return fail("invalid_output", "max_tokens");
  const text = response.content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("");
  let data: T;
  try {
    data = tidyStrings(format.parse(text) as T);
  } catch (error) {
    return fail("invalid_output", error instanceof Error ? error.message : String(error));
  }
  const rejected = request.validate?.(data) ?? null;
  if (rejected) return fail(rejected.startsWith("numbers:") ? "numbers_rejected" : "rejected", rejected);
  if (request.refine) data = request.refine(data);

  await record({ feature: ledgerFeature, model, usage, cost, ok: true });
  if (hash && !request.evaluation) {
    const ttl = request.cache?.ttlHours ?? 24;
    try {
      await prisma.aiResultCache.upsert({
        where: { feature_inputHash: { feature: request.feature, inputHash: hash } },
        create: { feature: request.feature, inputHash: hash, result: data as object, expiresAt: new Date(Date.now() + ttl * 3_600_000) },
        update: { result: data as object, createdAt: new Date(), expiresAt: new Date(Date.now() + ttl * 3_600_000) },
      });
    } catch {
      // A failed cache write only means the next identical request pays again.
    }
  }
  return { ok: true, data, cached: false, costUsd: cost, model };
}

/**
 * A validated answer already cached for these inputs, without calling
 * anything - for a screen that shows advice computed earlier (the Dashboard's
 * recap, the Inbox's wording, the subscription review) and never pays on
 * render. `identity` is the same feature, tier, system prompt and schema the
 * request that wrote it used, so the key matches runStructured's exactly.
 */
export async function cachedResult<T>(identity: CacheIdentity<T>, key: unknown): Promise<T | null> {
  try {
    const hash = resultCacheHash(identity, key);
    const hit = await prisma.aiResultCache.findUnique({ where: { feature_inputHash: { feature: identity.feature, inputHash: hash } } });
    if (!hit || (hit.expiresAt && hit.expiresAt.getTime() <= Date.now())) return null;
    const parsed = identity.schema.safeParse(hit.result);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
