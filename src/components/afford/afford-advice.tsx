"use client";

/**
 * C2 inside an Afford verdict (fix 4): once "Check affordability" returns,
 * the note is asked by itself - debounced, so only the latest of quick
 * checks calls - and shown as a short paragraph under the verdict. While it
 * loads, a quiet placeholder holds its place so the numbers do not move; any
 * failure (AI off, no key, budget spent, a rejected answer) shows nothing.
 * "Use this" only fills the form with a clearly better option (and checks
 * it again); nothing is recorded from here.
 */
import { useEffect, useRef, useState } from "react";

import { AiLabel } from "@/components/ai/ai-suggestion";
import { Button } from "@/components/ui/button";
import { adviceView, createAdviceScheduler, type AdviceScheduler } from "@/lib/ai/advice-request";
import { getDictionary, type Locale } from "@/lib/i18n";
import { affordAdviceAction } from "@/server/actions/ai";

import type { AffordOptionFacts } from "@/lib/ai/afford-advice";
import type { AffordAdviceOutcome } from "@/lib/data/ai-afford";

type Shown = Extract<AffordAdviceOutcome, { ok: true }>;
type Request = { key: string; token: unknown };

export function AffordAdvice({
  payload,
  verdictToken,
  onUse,
  locale,
}: {
  /** The purchase the verdict was computed for (the calculator's payload). */
  payload: unknown;
  /** Changes with every new verdict (its object), so a re-check asks again - the server answers a repeat from its cache. */
  verdictToken: unknown;
  onUse: (change: AffordOptionFacts["change"]) => void;
  locale: Locale;
}) {
  const t = getDictionary(locale).ai;
  // The latest answer and the request it answers: while it answers an older
  // request (or none yet), the note is loading.
  const [answered, setAnswered] = useState<{ key: string; token: unknown; advice: Shown | null } | null>(null);
  const scheduler = useRef<AdviceScheduler<Request> | null>(null);

  useEffect(() => {
    const asker = createAdviceScheduler<Request, { request: Request; result: AffordAdviceOutcome | null }>(
      async (request) => ({ request, result: await affordAdviceAction(JSON.parse(request.key)).catch(() => null) }),
      (answer) => {
        if (answer) setAnswered({ key: answer.request.key, token: answer.request.token, advice: adviceView(answer.result) });
      },
    );
    scheduler.current = asker;
    return () => asker.cancel();
  }, []);

  // The payload's text, not its object: the calculator builds a new object
  // on every render, and only a different purchase or a new verdict asks again.
  const payloadKey = JSON.stringify(payload);
  useEffect(() => {
    scheduler.current?.request({ key: payloadKey, token: verdictToken });
  }, [payloadKey, verdictToken]);

  const current = answered !== null && answered.key === payloadKey && answered.token === verdictToken;
  const state: { status: "loading" } | { status: "none" } | { status: "ready"; advice: Shown } = !current
    ? { status: "loading" }
    : answered.advice
      ? { status: "ready", advice: answered.advice }
      : { status: "none" };
  if (state.status === "none") return null;

  const label = (option: AffordOptionFacts) =>
    option.kind === "later"
      ? t.affordOption.later
      : option.kind === "installments"
        ? t.affordOption.installments(option.installments)
        : t.affordOption.account(option.accountName);

  return (
    <div
      className="mt-3 min-h-[4.25rem] border-t border-border/60 pt-3"
      data-ai-afford-advice={state.status}
      aria-busy={state.status === "loading"}
    >
      {state.status === "loading" ? (
        <div className="space-y-2" aria-label={t.affordLoading}>
          <div className="h-3 w-11/12 animate-pulse rounded bg-muted" />
          <div className="h-3 w-4/5 animate-pulse rounded bg-muted" />
          <div className="h-3 w-2/3 animate-pulse rounded bg-muted" />
        </div>
      ) : (
        <div className="space-y-2">
          <p className="text-sm text-foreground">
            {state.advice.text} <AiLabel locale={locale} />
          </p>
          {state.advice.recommended.kind !== "current" ? (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-hint text-muted-foreground">{label(state.advice.recommended)}</span>
              <Button type="button" size="sm" variant="outline" className="max-sm:min-h-11" onClick={() => onUse(state.advice.recommended.change)}>
                {t.affordUse}
              </Button>
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}
