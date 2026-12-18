"use client";

/**
 * The AI layer's shared bits of UI. Achromatic like the rest of the app: an
 * AI suggestion is labelled as one (a small sparkle and the word), never
 * coloured as a status, and is applied only by the owner's tap.
 */
import { Sparkles } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { getDictionary, type Locale } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { suggestCategoriesAction } from "@/server/actions/ai";

/** "AI suggestion", with the sentence that says nothing changes until applied. */
export function AiLabel({ locale, className }: { locale: Locale; className?: string }) {
  const t = getDictionary(locale).ai;
  return (
    <span className={cn("inline-flex items-center gap-1 text-badge text-muted-foreground", className)} title={t.badgeHint}>
      <Sparkles aria-hidden className="size-3" />
      {t.badge}
    </span>
  );
}

/** One category suggestion with its Apply button: "Groceries · Supermercado Nacional  [Apply]". */
export function CategorySuggestionChip({
  suggestion,
  onApply,
  applied,
  locale,
  className,
}: {
  suggestion: { category: string; merchant: string };
  onApply: () => void;
  applied: boolean;
  locale: Locale;
  className?: string;
}) {
  const t = getDictionary(locale).ai;
  return (
    <div className={cn("flex flex-wrap items-center gap-x-2 gap-y-1", className)} data-ai-category={suggestion.category}>
      <AiLabel locale={locale} />
      <span className="min-w-0 text-hint">
        <span className="font-medium">{suggestion.category}</span>
        {suggestion.merchant ? <span className="text-muted-foreground"> · {suggestion.merchant}</span> : null}
      </span>
      <Button type="button" size="xs" variant="outline" className="max-sm:min-h-9" disabled={applied} onClick={onApply}>
        {applied ? t.applied : t.apply}
      </Button>
    </div>
  );
}

export interface CategoryAiSuggestion {
  id: string;
  categoryId: string;
  category: string;
  merchant: string;
}

/**
 * C5's suggestions for `rows`, asked once when the list of rows changes
 * (a server action; the answer is cached server-side by its inputs, so a
 * reload does not pay again). Empty while waiting, when AI is off, or when
 * nothing could be suggested - the screen then is exactly as before.
 */
export function useCategorySuggestions(rows: { id: string; description: string; amount: number; currency: string }[]): Record<string, CategoryAiSuggestion> {
  const [suggestions, setSuggestions] = useState<Record<string, CategoryAiSuggestion>>({});
  const key = rows.map((row) => `${row.id}:${row.description}`).join("|");
  const asked = useRef<string | null>(null);
  useEffect(() => {
    if (!key || asked.current === key) return;
    asked.current = key;
    // One request per set of rows (the ref survives Strict Mode's second run
    // of this effect); its answer is kept only while the rows are still these.
    void suggestCategoriesAction(rows)
      .then((outcome) => {
        if (asked.current !== key || !outcome.ok) return;
        setSuggestions(Object.fromEntries(outcome.suggestions.map((suggestion) => [suggestion.id, suggestion])));
      })
      .catch(() => undefined);
    // `rows` is read through `key`; asking again for the same rows is what the ref prevents.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return suggestions;
}
