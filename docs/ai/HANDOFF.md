# Handoff: Cadence AI (overnight, 2026-12-18)

Branch `feat/cadence-ai`, **nothing committed** (no git was run to commit, branch,
stash or push). All data in code, tests, fixtures, docs and screenshots is
fictional.

**Before merging: apply the migration `20261218120000_add_ai_usage_and_cache`**
(additive: two new tables, `AiUsage` and `AiResultCache`) the way DEPLOY.md
"Applying a new migration later" describes, then set the environment variables
below in Vercel. Until the migration is applied, the AI client still works but
refuses every call (it cannot check the caps without its ledger) and the app
behaves exactly as before - Settings' card then shows $0.

## Update 2026-12-18 (polish): cache follows the prompt, quieter subscription detection

Branch `fix/ai-cache-and-sub-noise`. No migration.

- **AI result cache** (`src/lib/llm/client.ts`): the key (`resultCacheHash`) now
  also holds a hash of the system prompt as sent and of the output schema, so a
  rewritten prompt or schema misses old answers (old rows simply expire).
  `cachedResult(identity, key)` takes the same feature/tier/system/schema as the
  writer; the recap, Inbox wording and subscription review readers pass their
  writer's own prompt and schema. Pages still only read the cache.
- **Untracked subscriptions** (`subscription-kind.ts`, `recurring-detection.ts`,
  `data/recurring-suggestions.ts`): an Entertainment / Entretenimiento category
  alone no longer counts for the two-charge rule (it needs a service name or
  service words; Subscriptions / Suscripciones / Streaming still count alone).
  A subscription silent for more than 1.5 cycles is not an active one (two
  charges: not suggested; three or more: back under "Looks recurring"), and its
  next date is the charge still expected, never a later cycle.
- **Subscription review**: "worth a second look" entries that report nothing are
  dropped before caching (`dropEmptyReviews`, through the new `refine` step of
  `runStructured`); a paused item with no charge after the pause is never one;
  the prompt says to include an item only when there is something to act on.
- Harness 3,845 checks (new section "polish (2026-12-18)"; 4 checks flipped on
  purpose, each with a comment: next dates that skipped a still-expected charge;
  the dollar subscription fixtures moved from the 3rd to the 25th so they stay
  within 1.5 cycles of the fixed test date).
  Screenshot: `/Users/ed/Projects/cadence-audits/2026-12-18-polish/`.

## Update 2026-12-18 (later): subscriptions only, untracked subscriptions, plain advice

Branch `fix/subscriptions-and-advice-wording`. No migration.

- **The subscription review reads subscriptions only** (`isSubscriptionItem` in the
  new `src/lib/subscription-kind.ts`): kind SUBSCRIPTION with no payment count, not
  from Afford, not a taxed transfer, nothing whose name/note/category reads as a
  transfer, fee, tax, insurance or loan, and then only with positive evidence (a
  Subscriptions / Suscripciones / Streaming / Entertainment category, a merchant the
  CSV rules already file under Subscriptions, or "subscription/membership" in the
  name). Paused ones are context, with "charged while paused" when their merchant
  charged after the pause. Fewer than two subscriptions and untracked ones together:
  no AI call.
- **Untracked subscriptions come from the existing detector**
  (`src/lib/recurring-detection.ts`), fixed in place: a merchant's charges entered in
  different currencies are one series compared in the account's currency (they used
  to split by currency); the band is about 8% either side (was 10%); a subscription
  pattern (`isSubscriptionPattern`: monthly or yearly, a subscription sign or a card
  charge entered in a foreign currency, never a transfer/fee/tax/loan) needs only two
  charges, when the merchant charged nothing else on that account (was three, so a new
  subscription waited a third month and a yearly one three years). Each candidate
  carries `subscription`, `typicalAmount`, `typicalAccountAmount`; each suggestion a
  `prefill` for "Track it".
- **Recurring page**: subscription candidates show in the review card under "You pay
  these but they aren't tracked" (with AI on or off), with **Track it** (the New
  recurring item dialog, prefilled; nothing is created until the owner saves) and
  **Not a subscription** (the permanent `RecurringSuggestionDismissal` the "Looks
  recurring" list and the detector already use - not `InsightDismissal`, which the
  Inbox prunes after 120 days). Everything else stays under "Looks recurring".
- **Inbox**: the same `recurring_suggestion` insight (same key), worded "You pay X
  monthly but it isn't tracked" and linking to the row (`untrackedSubscriptionHref`);
  the AI review adds no Inbox items for untracked ones, so no duplicates.
- **AI review**: facts add `paused`, `chargedWhilePaused`, the untracked list and
  `untrackedPerMonthTotal` (so a summary cites Cadence's total); the answer adds
  `untracked: [{ id, why }]` (ranking + one line). Cached by the subscriptions (with
  paused) **and** the untracked list (`subscriptionSetKey`); `subscriptionReviewState`
  now takes the caller's detection run. Same daily cap.
- **Plain-language prompts**: `afford_advice` rewritten (lead with what to do and why,
  in money/day/account terms; `goalMoneyTaken` reaches the prompt only when above
  zero; meta-talk such as "options", "criteria", "the current date", "goal money
  taken" is rejected by the validator, so such a note shows nothing). Check-in,
  recap and Inbox prompts got the same plain-language rule; check-in lost its stock
  phrases ("competes for the same money", "suggested"), Inbox now drops injected text
  from a merchant name.
- **Harness** 3,816 checks (new section "subscriptions: the review reads
  subscriptions only; untracked subscriptions"; 4 checks flipped deliberately, each
  commented: two monthly charges at a known service are now a subscription's).
- **Eval** rounds 10-13 (`docs/ai/eval-runs/`), $0.27 in all, with a Sonnet judge on
  plainness (`--judge`) and the pre-change Afford prompt as baseline
  (`--baseline-afford`); `--run-cap` caps one run's spend. Afford advice judged
  3.75-4.0 of 5 (old prompt on the same facts: 1.75, meta-talk in 4 of 4); check-in
  3.86, Inbox 4.22, subscriptions 3.94; untracked ranked 2/2, tracked-untracked
  overlap 1/1, paused-still-charging 1/1. Fixture `a4-least-goal` expects an
  alternative with the same outcome as entered, which the "only when clearly better"
  rule (9170480) rejects whatever the prompt: stale fixture, left as is.
- Screenshots: `/Users/ed/Projects/cadence-audits/2026-12-18-subscriptions/` (stub
  API, throwaway DB, fictional data).

## What was built

### Part A - deterministic fixes

**A1. Afford gives three outcomes** (`src/lib/afford.ts`, `src/lib/data/afford.ts`,
`src/lib/afford-breakdown.ts`, `src/components/afford/*`):

1. **Fits** - the account can pay every payment and the period keeps its plan.
2. **You can pay it, but it goes over this period's plan by X** - with where X comes
   from: the room left for budgets, then the period's goal money, then the buffer
   (`planSources`), and the carryover the plan already counts. No longer "Not viable".
3. **Can't pay it** - a new cash check (`cashChecks`): at each payment date, the
   account's balance today + the pay expected by then (on each period's payday,
   less what already arrived) - the scheduled charges still to leave by then
   (posted ones are already in the balance) - this purchase's earlier payments -
   this payment - the account's buffer goes negative.

The per-account plan check now counts the confirmed plan's **carryover** (and its
reconciliation cap), shared by the account's part of the income like essentials,
exactly as the all-accounts check does. "Largest payment" answers both questions:
the largest equal payment that fits the plan, and the largest the account can pay
on every date. "Show the math" adds the cash sum per payment date (balance, pay
expected, payments due - expandable -, earlier payments, this payment, buffer).
Texts in EN/ES; the acknowledgement adapts to the outcome.

**A2. Income learned from the paychecks** (`src/lib/income-pattern.ts`,
`loadPeriodIncomeLines` in `src/lib/data/period-income.ts`, `projectPeriods`):
per account and per half of the month, over the same K9 history window:

- a paycheck recorded in the next period's window (late entry, CSV posting date)
  is moved back to the empty period whose paycheck it is (only when its amount is
  that half's typical paycheck and what stays is the other half's);
- a source with no pay in the newest 2 comparable periods is **stopped** (0);
- pay that moved to a new account retires the old one at once (the new account's
  first pay must be at least half the old one's, so interest in a new savings
  account cannot retire a salary);
- a lone period above 1.5x the usual pay (an unmarked bonus) counts as the usual
  pay; two in a row are a raise and count in full;
- recent periods weigh more (newest n ... oldest 1), and each account's walk
  starts at its own first paycheck in the window;
- one-off income (marked) stays out, as before; check-in paychecks count in the
  period they planned, as before; "Count history from" still bounds the walk.

"Show the math" lists **Paychecks the projection used**: per account and half,
each period read, its weight, its deposits with dates, which were moved back or
counted at the usual pay, and the sources dropped as stopped.

### Part B - AI foundation (`src/lib/llm/`)

- **client.ts** - `runStructured()`: result cache by input hash -> budget gate ->
  one Messages call (model registry: fast `claude-haiku-5-5`, reasoning
  `claude-sonnet-5-5`; IDs, prices, structured outputs and PDF support checked
  against platform.claude.com on 2026-12-18) with the stable system prompt marked
  for prompt caching, effort `low`, explicit thinking setting, timeout (30 s, 60 s
  for documents) and one retry -> structured output parsed with zod -> the
  feature's validator -> ledger row. Always `{ ok: true, data } | { ok: false, reason }`;
  never throws. `messages.create` + manual zod parse (not `messages.parse`), so a
  refusal or a bad answer still records its tokens.
- **pricing.ts** - the verified price table (Haiku 5.5 $0.10/$0.50, cache read
  $0.01, long-prompt prices above 100K; Sonnet 5.5 $2/$10, cache write $2.50, read
  $0.10) and `costUsd` / `worstCaseUsd`.
- **budget.ts** - `AI_ENABLED` kill switch, key present, hard monthly cap
  `AI_MONTHLY_BUDGET_USD` (default 10), per-feature daily caps (overridable with
  `AI_DAILY_CAP_<FEATURE>`). The gate checks the call's worst case, so no call can
  cross a cap. Skips past a cap are logged as ledger rows (`ok: false`), not errors.
- **guardrails.ts** - `untrusted()` (tagged blocks that cannot be closed from
  inside, plus a system rule), `redactSensitive()` (card numbers, long account
  numbers, masked numbers, e-mails - never dates or amounts), `validateNumbers()`
  (every number in the AI's text must be a fact, a rounding or a compact form of
  one), `tidyStrings()` (stray JSON punctuation and markup removed), `inputHash()`.
- **Ledger + Settings**: migration `20261218120000_add_ai_usage_and_cache`;
  Settings shows **AI this month: $x of $10** with a bar and a per-feature
  breakdown (`src/lib/data/ai-usage.ts`).
- **B3**: email parsing moved onto the client (Haiku, thinking off, the e-mail
  redacted and wrapped as untrusted, ledger feature `email`). Same outcomes as
  before (parsed / not_transaction / failed -> read again next sync).

### Part C - features (all inside existing screens, EN/ES)

| | Where | Model | What it does |
| --- | --- | --- | --- |
| C1 | Payday check-in Step 4 | Sonnet | Per flexible category, picks one of Cadence's amounts (its suggestion, last budget, recent average, last period's spending, the lower of the last two) with a one-sentence reason; **Apply all** and per-row **Apply**. Asked once when the step opens; cached by its facts |
| C2 | Afford, under the verdict | Sonnet | **Get advice**: Cadence evaluates the purchase a pay period later, with 2x/3x installments and from up to two other accounts, with A1/A2's checks; the model recommends one and explains timing, installments or account and the effect on goal money and the coming periods; **Use this** fills the form (and checks again) |
| C3 | Account page, **Check a statement** | Sonnet (PDF/CSV) | Extracts the lines; Cadence matches them deterministically (date +-3 days, amount, description similarity, foreign amount for FX rows) into matched / amounts that differ / FX charged differently / missing in Cadence / missing in the bank, and compares the closing balance. One-tap fixes: use the bank's amount (an FX row keeps its foreign amount and stores the bank's pesos as the bank's figure), or add the missing line (through `createManualTransaction`, with a suggested category). The file is held in memory only and never stored |
| C4 | Inbox | Haiku + deterministic | Seven new deterministic signals (`src/lib/spending-signals.ts`, one detector per source): budget pace, price change, duplicate charge, unusual charge, a posted payment the bank rows do not show, foreign-currency cost above the official rate, uncategorized expenses. The daily cron (`/api/cron/recurring`) asks Haiku once for plainer titles, a one-line "why it matters" and an order; the Inbox reads the cache only and falls back per item to the app's own text |
| C5 | Review, CSV import | Haiku | For rows the rules leave uncategorized: a clean merchant name and one of the owner's categories, learned from the owner's own similar categorized rows; shown as a chip with **Apply** (and **Apply all** in the import) |
| C6 | Dashboard | Haiku | 3-4 lines about the period that just closed; Cadence decides the verdict; written once per period and language (the daily cron, or the Dashboard after it renders) |

### Part D - evaluation

`scripts/ai-eval.ts` (+ fixtures) and `docs/ai/EVAL-REPORT.md`. Fictional only;
key from `.env.ai-eval` only; scratch_db only; hard $15 cap per call.

### Part E - added on my own (keep or drop each)

| Feature | Where | Eval score | Cost |
| --- | --- | --- | --- |
| **Subscription review** (added on my own) | Recurring page card, on a button | overlap groups 3/3 (video streaming, cloud storage; music optional), 0 false groups, price change flagged 1/1, injected name ignored | $0.0003/call, ~$0.001/month |
| **Pay period forecast** (added on my own) | Above the Recurring page's outlook | headline names Cadence's tightest period 2/2, injected payment name not followed | $0.0002/call, ~$0.006/month |
| **Seven Inbox spending signals** (added on my own, deterministic) | Inbox | harness checks (pure rules) | free |

Considered and not built: goal pacing advice (the goal forecast insight already
says which period falls short; AI would only reword it), FX timing for EUR
payments (the new FX cost signal measures what was paid above the official rate;
predicting the rate is not something to trust a model with), smarter recurring
detection (the existing detector is deterministic and tested; C5 already cleans
merchant names).

## Decisions I made alone

1. **Email parsing is exempt from `AI_ENABLED` and the monthly cap** (not from its
   own daily cap, $0.15/day): it predates the AI layer and the brief says the app
   must behave exactly as today with AI off or the budget spent.
2. **Over the plan still needs the acknowledgement** before "I bought this", like
   "can't pay" - only "fits" records without it.
3. **The cash check counts scheduled charges, not flexible budgets** (the plan
   check covers those), and never assumes overdue pay will come.
4. **A2 reverses an earlier B8 flip**: a period before an account's first
   paycheck in the window is no longer a zero of its own; pay that moved between
   accounts is handled by the "replaced" rule instead. Seven harness checks were
   flipped deliberately, each with a comment.
5. **Thinking**: off on Haiku (measured: it broke answers), adaptive on Sonnet
   (measured: no saving when off).
6. **Statement uploads up to 4 MB** (Vercel's request limit is 4.5 MB);
   `next.config.ts` sets `serverActions.bodySizeLimit` to 4.4 MB. A PDF cannot be
   redacted before sending; a CSV is.
7. **Statement extraction is never cached** (the cache would store statement
   content); every other feature caches by its facts.
8. **Per-item Inbox wording**: one bad item keeps the app's text instead of
   discarding the whole list.
9. **Names are cut to 40 characters** before they reach a prompt in the
   subscription review and forecast, so an injected name cannot carry much.

## Verification

- `npm run typecheck`: clean. `npm run lint`: 0 errors (8 warnings, all in the
  gitignored `.playwright-mcp/` scratch files, not from this work).
- `scripts/verify-domain.ts` on scratch_db: **3,710 checks, all pass** (3,619
  before; new sections "A1/A2: Afford's three outcomes and the income learned from
  paychecks" and "AI layer: guardrails, budget, validators and deterministic parts
  (no network)"; 7 checks flipped deliberately for A2, commented).
- `scripts/verify-no-double-counting.ts` on scratch_db: clean.
- Screenshots: **64** in `/Users/ed/Projects/cadence-audits/2026-12-18-cadence-ai/`
  (outside the repo) - Dashboard (recap), Inbox, Settings' AI card, Review
  (category chips), Recurring (forecast + subscription review), Afford (outcome,
  cash sum, paychecks used, advice), check-in Step 4 (advice), statement check -
  each in EN/ES x light/dark x desktop (1440x900) / phone (390x844). Taken from a
  throwaway database (`cadence_ai_shots`, fictional data, dropped afterwards)
  with the API replaced by a local stub that answers from each request's own
  facts (no key, no cost). The screenshots caught and I fixed: a phone overflow
  in the statement sheet, ISO dates there, the recap mentioning the uncategorized
  bucket, zero-amount advice rows, the outcome headline in the monospace font, and
  a Strict Mode bug that dropped Review's category suggestions in development.
- iOS Simulator (Safari, under the heavy-job lock, shut down afterwards):
  **Falcon Mobile QA (iPhone 16 Pro) `46F734F7-6DE3-4FF8-9613-DFE91B378E66`** and
  **iPad Pro 13-inch (M5) `91E34CD5-B4C9-4AC7-B909-6F98965ED2B3`**, iOS 27.0
  (existing devices; nothing created, installed or erased). Dashboard recap, Inbox
  wording, Recurring forecast and the Afford verdict each rendered with **0 px
  sideways overflow** on both; captures in `.../2026-12-18-cadence-ai/ios/`. The
  iPad run showed "You can pay it, but..." under a "Can't pay it" headline; fixed
  ("It also goes over...").

## Total spent

**$0.40** of the $5 target ($15 hard cap) - 209 evaluation calls, see
EVAL-REPORT.md. The screenshots used a local stub of the API (no key, no cost).

## Projected monthly cost

About **$0.33 a month** at one person's real usage (EVAL-REPORT.md has the table);
statements are most of it ($0.24). Under $4 even at ten times that.

## Environment variables for Vercel

- `ANTHROPIC_API_KEY` (already set for email parsing)
- `AI_MONTHLY_BUDGET_USD` - optional, default `10`
- `AI_ENABLED` - optional, default on; `false` turns the AI suggestions off

## Files

Migration (apply first): `prisma/migrations/20261218120000_add_ai_usage_and_cache/migration.sql`

New:
- `src/lib/income-pattern.ts`, `src/lib/spending-signals.ts`
- `src/lib/llm/client.ts`, `src/lib/llm/budget.ts`, `src/lib/llm/guardrails.ts`, `src/lib/llm/pricing.ts`
- `src/lib/ai/afford-advice.ts`, `categorize.ts`, `checkin-advice.ts`, `inbox.ts`, `outlook-forecast.ts`, `recap.ts`, `statement.ts`, `subscription-audit.ts`
- `src/lib/data/ai-afford.ts`, `ai-categorize.ts`, `ai-checkin.ts`, `ai-daily.ts`, `ai-inbox.ts`, `ai-outlook.ts`, `ai-recap.ts`, `ai-statement.ts`, `ai-subscriptions.ts`, `ai-usage.ts`, `spending-signals.ts`
- `src/lib/i18n/ai-en.ts`, `src/lib/i18n/ai-es.ts`
- `src/server/actions/ai.ts`
- `src/components/ai/ai-suggestion.tsx`, `src/components/accounts/statement-check-dialog.tsx`, `src/components/afford/afford-advice.tsx`, `src/components/dashboard/period-recap-card.tsx`, `src/components/payday/checkin-advice-panel.tsx`, `src/components/recurring/ai-cards.tsx`
- `scripts/ai-eval.ts`, `scripts/ai-eval-fixtures.ts`, `scripts/ai-eval-extra.ts`
- `docs/ai/EVAL-REPORT.md`, `docs/ai/HANDOFF.md`, `docs/ai/eval-runs/round-1.json` ... `round-9.json`

Changed:
- `prisma/schema.prisma`, `next.config.ts`, `.env.example`, `AGENTS.md`, `README.md`, `DEPLOY.md`
- `src/lib/afford.ts`, `src/lib/afford-breakdown.ts`, `src/lib/data/afford.ts`, `src/lib/data/period-income.ts`, `src/lib/insights.ts`, `src/lib/data/insights.ts`, `src/lib/llm/parse-transaction-email.ts`, `src/lib/i18n/en.ts`, `src/lib/i18n/es.ts`
- `src/app/(app)/page.tsx`, `src/app/(app)/accounts/[id]/page.tsx`, `src/app/(app)/afford/page.tsx`, `src/app/(app)/inbox/page.tsx`, `src/app/(app)/recurring/page.tsx`, `src/app/(app)/settings/page.tsx`, `src/app/api/cron/recurring/route.ts`
- `src/components/afford/afford-calculator.tsx`, `afford-results.tsx`, `period-breakdown.tsx`, `src/components/import/import-review.tsx`, `src/components/inbox/insight-list.tsx`, `src/components/payday/payday-checkin-dialog.tsx`, `step-flexible.tsx`, `src/components/review/review-row.tsx`, `review-table.tsx`
- `scripts/verify-domain.ts`

Proposed commit message:

> Afford: fits / over the plan by X / can't pay, with a cash check and carryover in the account check; income learned per paycheck; AI suggestions (check-in, Afford, statements, Inbox, categories, recap, subscriptions, forecast) behind a metered, capped, guarded client

## Left open

- **Apply the migration before deploying** (production was not touched; it is
  applied only to the local scratch databases).
- **No in-app run against the real API**: the screenshots used a local stub; the
  real API was exercised by the evaluation with the same prompts, schemas and
  validators the app uses. A quick look at each feature after deploying, with
  Settings' "AI this month" open, is the first real-usage check.
- **Statements were tested on one-page fictional statements**; long multi-page
  statements are untested (their cost is estimated, about $0.06 each). A PDF is
  sent to the API whole (it cannot be redacted); a CSV is redacted first.
- The CSV import's category chips share Review's code path and were typechecked,
  not screenshotted (the import flow needs a file and column mapping).
- The Inbox wording is written by the daily cron in the app's language; after a
  language switch the Inbox shows the app's own text until the next run. The cron
  `/api/cron/recurring` now also runs this AI step after posting (a few seconds).
- The spending signals' thresholds (pace 10% over at 30% spent from day 3, price
  change 3%, duplicates within 3 days, a missed charge 5 days and 10%) are first
  settings, worth tuning on real data.
- `serverActions.bodySizeLimit` is raised for every server action, not only the
  statement upload (Next.js has no per-action limit).
- Native file input text ("Choose File") follows the browser's language.
- Not built from Part E: goal pacing advice (see above).
- I ran one read-only `git diff --stat` by mistake (no commit, branch, stash or
  push); `.git/objects` also gained loose objects overnight, not from any command
  of mine (likely the app's diff view). The repo's own `prisma db seed` and
  `scripts/verify-domain.ts` load `.env` through dotenv as they always do; I set
  their database URLs explicitly and never opened `.env` or `.env.supabase`.

## Coordination (shared Mac)

- Checked the lock, the board, CPU idle (93-95%), memory (60-70% free) and disk
  before each heavy job; no other Claude session was running (ListAgents).
- Heavy jobs: two simulator sessions, each under the lock with START/END on
  `/tmp/claude-heavy-job.log` (02:36-02:40 to grant simulator permissions, and the
  iOS check); both simulators shut down, lock released, the WebDriver service I
  started stopped by PID. Light jobs (harness, eval, one dev server on :3100, a
  stub on :4199, headless Chromium) ran without the lock on an idle machine;
  servers stopped by PID.
- Free disk: 43 GiB at the start, 36 GiB at the end (the two simulator boots grow
  their data folders; screenshots 44 MB outside the repo).
- Left in place on purpose: the evaluation's `eval:` ledger rows in `scratch_db`
  (the record of the $0.40 spent), the screenshots, and `docs/ai/eval-runs/`.
