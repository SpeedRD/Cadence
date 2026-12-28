<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

# Cadence project notes

- Living docs: `README.md` (features and setup), `DEPLOY.md` (Supabase/Vercel,
  applying migrations through the *session* pooler - the transaction pooler
  hangs on DDL), `PHASE2.md` (email ingestion).
  `docs/superpowers/` is a historical record of past plans and specs, not
  living documentation - do not update it to match the code.
- Tests: `DATABASE_URL="postgres://.../scratch_db" npx tsx scripts/verify-domain.ts`
  is the only test harness. It writes rows and deletes them at the end, so
  point it at a scratch database, never one holding real data. Add checks as
  `check`/`eq` blocks; there is no Jest/Vitest.
- Integrity audit: `DATABASE_URL="postgres://.../any_db" npx tsx scripts/verify-no-double-counting.ts`
  checks real data for the five pairs of mechanisms that could count one
  commitment twice or drop it (goal-contribution twins, SEMI_MONTHLY anchors,
  Afford's goal estimate vs confirmed GOAL rows, a posted RECURRING or
  PAYDAY_CHECKIN row vs a row brought in for the same money, and a deposit
  earmarked for a recurring occurrence vs the income estimate and the
  occurrence it lowers). Read-only at the database
  level (`default_transaction_read_only=on` on its connection), so it is safe
  against real data. Exit 1 is a finding to investigate, never something to
  fix inside the script. It computes each side of every pair from the raw
  rows and compares it with what the app's readers report; pairs 4 and 5
  use the script's own matching (SQL and plain code) rather than the app's
  matcher on purpose, so a gap in the matcher is found rather than
  inherited - keep them independent.
- Migrations: `npm run db:migrate` (`prisma migrate deploy`) connects through
  `DIRECT_URL` (`prisma7.config.ts`), which must be session-capable. Local dev
  has only `DATABASE_URL` and falls back to it.
- Recurring items post through exactly one code path,
  `postDueRecurringItems()` in `src/lib/recurring-posting.ts`, called by
  `/api/cron/recurring` and by `getAppContext()` on every request. Do not add
  a second one.
- Whether a charge the user entered already paid a recurring occurrence is
  decided in one place, `planSettlements()` in `src/lib/recurring-settlement.ts`
  (loaded by `loadSettlementPlan()` in `src/lib/data/recurring-settlement.ts`),
  and read by posting and the payday check-in alike. Only posting persists a
  pairing, as a `RecurringSettlement` row - except the user's own answer
  "It's that payment" for a manual entry, a CSV row or an approved receipt
  (written only by `recordUpcomingPayment()` in
  `src/lib/data/posted-duplicates.ts`), which records it before the
  occurrence falls due; `loadSettlementPlan()` then treats that occurrence as
  settled by its row. A schedule edit or a skip of missed occurrences may
  later re-key or claim an existing row (`src/lib/data/recurring.ts`), never
  create one. Reuse it rather than matching charges to items a
  second way.
- Every average over past periods reads them through the one history window,
  `comparableHistory()` and its helpers in `src/lib/history-window.ts`:
  complete periods only, Settings' "Count history
  from" date applied by period, a partial first period of spending skipped,
  and the monthly windows derived from the same boundary. Do not walk
  periods for an average a second way.
- The reverse question - is a CSV row, a receipt being approved or a manual
  entry the money a RECURRING row or a check-in's paycheck already holds? -
  is `planPostedDuplicates()` in the same file (loaded by
  `findPostedDuplicates()` in `src/lib/data/posted-duplicates.ts`), on the same
  window and look-alike guard. A match is only ever put to the user ("It's
  the posted charge" / "It's a different charge"); never resolve one silently.
- A deposit set aside for a recurring occurrence is a `RecurringEarmark`
  row (rules in `src/lib/earmarks.ts`, written only by `saveEarmarks()` in
  `src/lib/data/earmark-targets.ts`). It lowers an occurrence's cost in one
  place, `wholeAmount`/`outstandingAmount` in `src/lib/period-commitments.ts`
  (the loader applies it); read an occurrence's cost through those, never
  `occurrence.amount`, which stays the charge itself. Its earmarked part is
  left out of the period income estimate (`src/lib/period-income.ts`).
- A Transaction is stored in its account's currency:
  every write converts through `src/lib/account-money.ts` (`toAccountMoney`,
  `inAccountCurrency`, `transferLegsInAccounts`), keeping `originalAmount`,
  `originalCurrency` and `rate` when the entry was in another currency. Rows
  written before that may still be foreign to their account; read them
  through `accountAmount` (today's rate for those, as before) and compare
  money with `exactAmountIn`/`sameMoneyExactly`, never by `currency ===`
  against an item's currency. `Transaction.isBankFigure` says the stored
  amount is the bank's own figure (the form's "Amount charged in ...", or
  "It's the posted charge" taking one); any other write that sets a row's
  money decides it through `keepsBankFigure`, so a re-conversion clears it. `scripts/backfill-account-currency.ts` (dry
  run by default) stores the old rows; never run it against production.
- New `/api/cron/*` routes must be added to `BEARER_AUTH_PATHS` in
  `src/proxy.ts`, or the proxy redirects them to `/login` before the
  handler's bearer check ever runs.
- Banco Popular (`source: "bpd"`) ExchangeRate rows are validated and written
  in exactly one place, `storeBpdRates()` in `src/lib/bpd-rates.ts`, used by
  both the on-demand fetch and the scraper's `/api/cron/bpd-rate/ingest`
  route. It writes the publication's `BpdRatePublication` row (the rate
  history: buy and sell, first capture of each asOf kept) in the same
  database transaction; the only other writer is
  `scripts/backfill-bpd-rate-history.ts`, from the scraper's run logs. Buy
  rates are judged by `bpdBuyRates()` and never refuse a sell rate. The bank's feed blocks every server-side client (Incapsula), so
  the rows in practice come from `scripts/scrape-bpd-rate.ts` run by
  `.github/workflows/scrape-bpd-rate.yml` in a real headed browser; never
  add headers, proxies or fingerprint tweaks to that script - if a genuine
  browser is refused, report it. The pure bounds/parsing live in
  `src/lib/bpd-rate-payload.ts` (database-free, so the script can import
  it).
- Standing signals ("insights") go through one registry,
  `INSIGHT_DETECTORS` in `src/lib/insights.ts`: a detector is a pure
  `(InsightContext) => Insight[]` that re-presents a result the app already
  computes, never a second copy of its detection logic. The Inbox page and
  the nav badge both read the request-cached `getInsights()` in
  `src/lib/data/insights.ts`; dismissals live in `InsightDismissal`
  (source + key), not in per-source tables.
- Screenshots in `screenshots/` are captured from a throwaway database seeded
  with fictional data. Never commit a screenshot taken against real data.
- Verify mobile UX changes in the iOS Simulator's Safari, not only in
  Chromium/Playwright. iOS WebKit's form-control theme overrides author CSS
  in ways Chromium never shows: it forces date inputs to
  `box-sizing: content-box` unless their width is a fixed length. Against a
  scratch-DB dev server on port 3100, use only these shared devices:
  - Large iPhone (default phone check): "Audit 18 Pro Max",
    `331C2357-8801-4472-9BFE-409973DC9761`
  - iPad (default tablet check; above `sm`, so it must keep the desktop
    presentation): "iPad Pro 13-inch (M5)",
    `91E34CD5-B4C9-4AC7-B909-6F98965ED2B3`
  - Normal iPhone: "CAASD Sweep iPhone",
    `96DC62F0-B09D-4402-8CEE-21D88C64B425`
  - Small iPhone: "Audit SE3", `1C38F822-AC1A-4B2A-86C8-7BAC63785AE4`
  - Android: emulator `pleamar-test`

  Check they exist with `xcrun simctl list devices available`. If one is
  missing, stop and tell the owner: never create, erase or delete a device,
  never download a runtime, and never uninstall another project's app. One
  session at a time, under the heavy-job lock (`/tmp/claude-heavy-job.lock`).
  If a layout check needs the 11-inch iPad size, use a browser viewport of
  that size and say so in the report.

  Boot each with `xcrun simctl boot <udid>`, then
  `xcrun simctl bootstatus <udid> -b`. Drive Safari through `safaridriver -p 4444`
  with WebDriver capabilities `{"browserName":"Safari","platformName":"iOS",
  "safari:useSimulator":true,"safari:deviceUDID":"<udid>"}`. Add the minted
  `cadence_session` cookie on `http://localhost:3100/login`, navigate, and
  measure with `getBoundingClientRect`/`getComputedStyle` through
  `/execute/sync`. Capture evidence with
  `xcrun simctl io <udid> screenshot <file>.png` and end each WebDriver
  session (DELETE), because a new one is refused while the old one is paired.
  `xcrun simctl shutdown <udid>` when done.
- Every call to Claude goes through `runStructured()` in
  `src/lib/llm/client.ts`: the result cache, the budget gate
  (`src/lib/llm/budget.ts`: `AI_ENABLED`, the key, the monthly cap and each
  feature's daily cap), structured output, the guardrails
  (`src/lib/llm/guardrails.ts`) and the `AiUsage` ledger. Never call the SDK
  directly. The AI never computes money: give it figures Cadence computed and
  validate every number in its text with `validateNumbers`; pass third-party
  text through `untrusted()`/`redactSensitive()`; never write anything on the
  AI's say-so - suggestions are applied by the owner's tap. Feature prompts and
  validators are pure modules in `src/lib/ai/`; `scripts/ai-eval.ts` (key from
  `.env.ai-eval` only, scratch_db only, `--cap`, hard $15) scores them against
  the fictional ground truth in `scripts/ai-eval-fixtures.ts`.
