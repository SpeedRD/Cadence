# Deploying production to Supabase

Cadence was built against a local Postgres instance at `127.0.0.1:5432`. This
covers moving the **production** database to an existing Supabase project.
Local development is unaffected — keep using your local `DATABASE_URL` in
`.env`.

Supabase gives you two connection strings (Project Settings → Database →
Connection string):

- **Transaction pooler** (port `6543`, `?pgbouncer=true`) → `DATABASE_URL`,
  used by the deployed app at runtime.
- **Session pooler** (port `5432`) → `DIRECT_URL`, used by the Prisma CLI for
  migrations/seeding, which need a session-capable connection the transaction
  pooler doesn't support for DDL.

**Migrations must go through the session pooler, never the transaction
pooler.** `prisma migrate deploy` takes a session-level advisory lock and runs
DDL; against the transaction-mode pooler (port `6543`, `?pgbouncer=true`) it
does not fail cleanly, it hangs. If a migration run sits there doing nothing,
check that `DIRECT_URL` is the port `5432` string before anything else.

## 1. Create a local, private `.env.supabase`

This file is for running migrations against Supabase from your machine. It's
covered by `.env*` in `.gitignore`, so it will not be committed.

```bash
cat > .env.supabase <<'EOF'
DATABASE_URL="postgresql://postgres.xxxx:PASSWORD@aws-0-region.pooler.supabase.com:6543/postgres?pgbouncer=true"
DIRECT_URL="postgresql://postgres.xxxx:PASSWORD@aws-0-region.pooler.supabase.com:5432/postgres"
EOF
```

Replace both placeholder values with the real connection strings from your
Supabase project. Never commit this file or paste its contents anywhere.

## 2. Load it into your shell

```bash
set -a
source .env.supabase
set +a
```

`set -a` exports every variable `source` sets, so the commands below (and the
Prisma CLI, via `prisma7.config.ts`) can see `DATABASE_URL`/`DIRECT_URL`
without editing any file.

## 3. Apply existing migrations to Supabase

```bash
npm run db:migrate
```

This runs `prisma migrate deploy`, which — via `prisma7.config.ts` — connects
using `DIRECT_URL` (falling back to `DATABASE_URL` only if `DIRECT_URL` is
unset). It applies the migrations already in `prisma/migrations/` as-is; it
does not generate new ones.

## 4. Seed the fresh database

```bash
npm run db:seed
```

Runs `prisma/seed.ts` (also via `DIRECT_URL`) to insert the default categories
and the `Settings` singleton. Idempotent — safe to re-run.

## 5. Confirm the database is reachable

```bash
npx prisma migrate status
```

This connects with the same CLI datasource (`DIRECT_URL`) and reports applied
migrations without changing anything — a quick way to confirm Supabase is
reachable and up to date before moving on.

When you're done, unset the loaded variables so your shell falls back to your
local `.env` for `npm run dev`:

```bash
unset DATABASE_URL DIRECT_URL
```

## 6. Configure Vercel production variables

In the Vercel project → Settings → Environment Variables (Production), set:

- `DATABASE_URL` — the Supabase transaction pooler string (port `6543`, `?pgbouncer=true`)
- `DIRECT_URL` — the Supabase session pooler string (port `5432`)
- `APP_TIMEZONE` — `America/Santo_Domingo`
- `RECOVERY_SECRET` — optional; enables "Forgot your PIN?" on the unlock screen (`openssl rand -hex 32`, kept in a password manager). Without it a forgotten PIN can only be reset by nulling `Settings.pinHash` in the database.
- `SESSION_SECRET`, `OAUTH_ENCRYPTION_KEY`, `CRON_SECRET` — existing values, or generate new ones (see [PHASE2.md](./PHASE2.md)). `CRON_SECRET` gates the cron routes in `vercel.json`: `/api/cron/ingest` (email sync, daily 04:00 UTC), `/api/cron/recurring` (posts due recurring items, daily 04:15 UTC) and `/api/cron/bpd-rate` (Banco Popular rate cache warm, daily 01:00 UTC). Without it none of the crons does anything.
- `BPD_SCRAPE_INGEST_SECRET` — `openssl rand -hex 32`. Gates `/api/cron/bpd-rate/ingest`, where the GitHub Actions scraper posts Banco Popular's rate (section 9). Deliberately not `CRON_SECRET`: this value also lives on GitHub, and on its own it can only write a rate row that passes the server's plausibility checks.
- `APP_URL` — the canonical production origin, e.g. `https://cadence.vercel.app` or your custom domain (no trailing slash). Required for Gmail OAuth to work in production — see [PHASE2.md](./PHASE2.md).
- `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`
- `MICROSOFT_CLIENT_ID`, `MICROSOFT_CLIENT_SECRET`
- `ANTHROPIC_API_KEY` — email parsing and the AI suggestions.
- `AI_MONTHLY_BUDGET_USD` — optional hard monthly cap on AI spend (default `10`).
- `AI_ENABLED` — optional; `false` turns the AI suggestions off (email parsing keeps running).

The AI layer needs the `20261218120000_add_ai_usage_and_cache` migration (its
spend ledger and result cache) applied first, like any migration below.

None of these should carry a `NEXT_PUBLIC_` prefix — they're all server-only.

## 7. Redeploy

Changing environment variables in Vercel does not affect a deployment already
running — it only takes effect on the next build. Trigger one:

```bash
vercel --prod
```

or push a commit, or use **Deployments → Redeploy** in the dashboard.

## 8. Verify

Open the production URL's `/login` page and confirm it loads (no more Prisma
`P1001`), then sign in / set a PIN to confirm reads and writes both work
against Supabase.

## 9. Banco Popular rate scraper (GitHub Actions)

Banco Popular's rates feed sits behind bot protection that refuses every
server-side HTTP client, so the app's own fetch and the Vercel cron never get
a rate from it and fall back to open.er-api.com. A real browser is served
normally, so `.github/workflows/scrape-bpd-rate.yml` runs
`scripts/scrape-bpd-rate.ts` once a day (22:00 UTC, 18:00 in Santo Domingo)
in headed Chromium on a GitHub runner and posts the captured rate to
`/api/cron/bpd-rate/ingest`, which re-validates it and stores it exactly as
the on-demand path would have. The bank's buy rates travel with it and are
recorded beside the sell rates when plausible; a missing or implausible buy
side is stored as null and never fails the run. Each publication is also
kept, once, in `BpdRatePublication` (the rate history).

In the GitHub repository → Settings → Secrets and variables → Actions:

- **Secret** `BPD_SCRAPE_INGEST_SECRET` — the same value set on Vercel in
  section 6. If they differ every run fails with `HTTP 401`.
- **Variable** `CADENCE_APP_URL` — the production origin, e.g.
  `https://cadence.vercel.app`, no trailing slash.

Nothing else is needed: the job has no database access and never needs one.
Trigger it once by hand from the Actions tab (**Scrape Banco Popular rate →
Run workflow**) rather than waiting for the schedule. A green run logs the
captured rate and the endpoint's `stored: true` reply; Settings then shows
"from Banco Popular (<date>)" as the rate source instead of open.er-api.com.
A red run means nothing was written - read its log: `feed not ready` /
`never answered with JSON` is the bank's site not serving the browser,
`failed validation` is a dollar sell rate outside the 55-75 DOP band, a euro
sell rate whose EUR/USD against it is outside 0.8-1.6, or missing fields, `HTTP 401` is a secret mismatch, and `outside the 7-day freshness
window` means the bank has not published for over a week.

Publications captured before `BpdRatePublication` existed are only in the
workflow's run logs (kept 90 days). After the migration that adds the table
is deployed, copy them in once with the gh CLI signed in to this repository:

```bash
DATABASE_URL="<the DIRECT_URL value>" npx tsx scripts/backfill-bpd-rate-history.ts           # dry run: lists what it would insert
DATABASE_URL="<the DIRECT_URL value>" npx tsx scripts/backfill-bpd-rate-history.ts --apply   # inserts, in one transaction
```

It stores the sell rates only (the logs have no buy rates), never changes a
publication already stored, and a second run inserts nothing.

## Applying a new migration later

The Vercel build runs `prisma generate && next build` only — it never applies
migrations. Every time `prisma/migrations/` gains a folder, apply it to
Supabase yourself **before** the code that depends on it goes live, using the
same session-pooler connection as step 3:

```bash
set -a; source .env.supabase; set +a
npx prisma migrate status      # shows the pending migration(s)
npm run db:migrate             # prisma migrate deploy via DIRECT_URL
npx prisma migrate status      # should now report "Database schema is up to date"
unset DATABASE_URL DIRECT_URL
```

Then deploy (push, or `vercel --prod`). If `db:migrate` hangs instead of
finishing in a few seconds, `DIRECT_URL` is pointing at the transaction pooler
- see the note at the top of this file.

Order matters in the other direction too: deploying code that reads a column
its migration has not created yet takes the whole app down with a Prisma
error, so migrate first, deploy second.

### Storing older rows in their account's currency (one-off)

The migration `20260930200000_add_transaction_original_amount` adds
`Transaction.originalAmount`, `originalCurrency` and `rate`; from then on every
new row is stored in its account's currency. Rows written before it in another
currency than their account's keep reading as they always did (converted at
today's rate) until `scripts/backfill-account-currency.ts` stores them at
today's rate, keeping what they were entered as. It is safe to deploy the code
first and run the backfill whenever you choose:

```bash
set -a; source .env.supabase; set +a
DATABASE_URL="$DIRECT_URL" npx tsx scripts/backfill-account-currency.ts          # dry run: prints every row and balance, writes nothing
DATABASE_URL="$DIRECT_URL" npx tsx scripts/backfill-account-currency.ts --apply  # writes, in one transaction
unset DATABASE_URL DIRECT_URL
```

Each account's balance reads the same before and after. It refuses `--apply`
until the migration is applied, and a second `--apply` changes nothing. Open
the app once first if Settings says the exchange rates are stale: the script
uses the stored rates and never fetches. It converts only at rates the app
itself would write down - DOP needs Banco Popular's rate in its 7-day window,
EUR the bank's rate or an open.er-api.com rate fetched within the last day -
never at the fallback constants. A row without one is listed as "cannot
convert: rates not fit", and `--apply` then writes nothing and exits 1.
