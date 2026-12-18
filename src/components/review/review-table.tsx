"use client";

import { useState } from "react";

import type { Option } from "@/components/form/selects";
import { ReviewEditDialog } from "@/components/review/review-edit-dialog";
import { useCategorySuggestions } from "@/components/ai/ai-suggestion";
import { initialPicks, ReviewCard, ReviewRow } from "@/components/review/review-row";
import {
  Table,
  TableBody,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";

import { getDictionary, type Locale } from "@/lib/i18n";
import type { PostedMatch } from "@/lib/data/posted-duplicates";
import type { StagedRow } from "@/lib/data/staged";

export function ReviewTable({
  rows,
  accounts,
  categories,
  postedMatches,
  locale,
}: {
  rows: StagedRow[];
  accounts: Option[];
  categories: Option[];
  /** Pending rows' posted matches by row id, then account id (see stagedPostedMatches). */
  postedMatches: Record<string, Record<string, PostedMatch>>;
  locale: Locale;
}) {
  const t = getDictionary(locale).review;
  const common = getDictionary(locale).common;
  const [editing, setEditing] = useState<StagedRow | null>(null);
  // The reviewer's account/category picks, shared by the table row and the
  // phone card so a pick survives a rotation across the breakpoint.
  const [picks, setPicks] = useState<Record<string, { accountId: string; categoryId: string }>>({});
  // C5: an AI category suggestion for each pending row that arrived with no
  // category - shown under the picker, applied only by its Apply button.
  const aiSuggestions = useCategorySuggestions(
    rows
      .filter((row) => row.status === "PENDING" && !row.suggestedCategoryId)
      .map((row) => ({ id: row.id, description: row.rawDescription, amount: row.amount, currency: row.currency })),
  );
  const picksFor = (row: StagedRow) => {
    const current = picks[row.id] ?? initialPicks(row);
    const suggestion = aiSuggestions[row.id];
    return {
      aiSuggestion: suggestion && categories.some((category) => category.id === suggestion.categoryId) ? suggestion : undefined,
      postedMatch: postedMatches[row.id]?.[current.accountId] ?? null,
      accountId: current.accountId,
      categoryId: current.categoryId,
      onAccountChange: (accountId: string) =>
        setPicks((all) => ({ ...all, [row.id]: { ...current, ...all[row.id], accountId } })),
      onCategoryChange: (categoryId: string) =>
        setPicks((all) => ({ ...all, [row.id]: { ...current, ...all[row.id], categoryId } })),
    };
  };

  return (
    <>
      <div className="hidden overflow-x-auto sm:block">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="w-[104px]">{common.date}</TableHead>
              <TableHead>{common.description}</TableHead>
              <TableHead className="text-right">{common.amount}</TableHead>
              <TableHead>{common.account}</TableHead>
              <TableHead>{common.category}</TableHead>
              <TableHead className="w-56">{t.colActions}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row) => (
              <ReviewRow
                key={row.id}
                row={row}
                accounts={accounts}
                categories={categories}
                onEdit={() => setEditing(row)}
                locale={locale}
                {...picksFor(row)}
              />
            ))}
          </TableBody>
        </Table>
      </div>

      <ul className="divide-y border-t sm:hidden">
        {rows.map((row) => (
          <ReviewCard
            key={row.id}
            row={row}
            accounts={accounts}
            categories={categories}
            onEdit={() => setEditing(row)}
            locale={locale}
            {...picksFor(row)}
          />
        ))}
      </ul>

      {/* The dialog starts from the row's picks and saves them to the row, so
          once it saves the picks have nothing left to say: they are dropped
          and the row is read as saved. */}
      {editing ? (
        <ReviewEditDialog
          row={editing}
          picks={picks[editing.id] ?? initialPicks(editing)}
          accounts={accounts}
          categories={categories}
          open
          onOpenChange={(next) => !next && setEditing(null)}
          onSaved={() =>
            setPicks((all) => {
              const rest = { ...all };
              delete rest[editing.id];
              return rest;
            })
          }
          locale={locale}
        />
      ) : null}
    </>
  );
}
