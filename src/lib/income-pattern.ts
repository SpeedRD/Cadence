/**
 * Afford's income projection, learned from the paychecks themselves (A2).
 *
 * Period income (K5, src/lib/period-income.ts) attributes each deposit to
 * the period it funds; Afford averages the same half of the month over the
 * one history window (K9). A plain average over that walk goes wrong in
 * three ways this module corrects, per account and per half of the month:
 *
 *   - A paycheck recorded in the next period's window (typed in late, or
 *     brought in by CSV with the posting date) leaves its own period empty
 *     and doubles the next one. recognizePaychecks moves such a deposit
 *     back when its own half has a regular paycheck the empty period is
 *     missing and the amount is that half's, not the other's.
 *   - An income source that stopped (a second job, a contract that ended)
 *     still lifts an average of six periods for months. One with no pay in
 *     the newest STOPPED_AFTER comparable periods projects nothing.
 *   - A period far above the account's usual pay that nobody marked
 *     one-off (a bonus, a sale) is counted at the usual pay, the rest set
 *     aside as irregular - unless the period next to it is as high, which
 *     is a raise, not a bonus. Income marked one-off never gets here (K5's
 *     estimate basis leaves it out).
 *   - The oldest period of the walk far off the pay every newer period
 *     agrees on (a job change split over several deposits, the pay before
 *     a raise) is counted at that agreed pay: a lone dip or jump at the far
 *     end of the walk is not the usual pay. A pay cut is not smoothed: two
 *     low periods in a row are newer periods that disagree with the ones
 *     before them, so nothing is replaced.
 *
 * The periods that remain are weighted toward the recent ones (the newest
 * counts `n` times, the oldest once), so a raise shows up within a period or
 * two instead of six. Each account's walk starts at its own first paycheck
 * in the window, not the oldest pay of any account: a period before an
 * account received anything is not a zero of its own.
 *
 * Pure - no Prisma - so scripts/verify-domain.ts checks it directly; the
 * loader is projectPeriods in src/lib/data/afford.ts.
 */
import { round2 } from "@/lib/money";

/** No pay in this many newest comparable periods: the source has stopped and projects nothing. */
export const STOPPED_AFTER = 2;

/** A period above this multiple of the account's usual pay (its median) counts at the usual pay. */
export const IRREGULAR_MULTIPLE = 1.5;

/** How close (as a share of the typical paycheck) an amount must be to read as that half's paycheck. */
export const PAYCHECK_TOLERANCE = 0.15;

/** A new account's first pay must be at least this share of an old account's usual pay to read as the pay that moved. */
export const REPLACED_MIN_SHARE = 0.5;

/** Fewest paying periods before the irregular rule applies: with two, neither can be told apart as the usual one. */
export const MIN_PERIODS_FOR_IRREGULAR = 3;

/**
 * The oldest period counts at the newer periods' agreed pay when it is more
 * than this share away from it (above or below), and every newer period is
 * within PAYCHECK_TOLERANCE of that pay.
 */
export const OLDEST_OUTLIER_GAP = 0.25;

/** One counted deposit (or check-in paycheck), as loadPeriodIncomeLines gives it. */
export interface PaycheckLine {
  periodKey: string;
  accountId: string;
  date: Date;
  /** In the account's currency. */
  amount: number;
  kind: "deposit" | "checkin";
  transactionId: string | null;
  note: string | null;
}

/** A line after recognizePaychecks: `movedFrom` is the period it was attributed to before it was moved back. */
export interface RecognizedLine extends PaycheckLine {
  movedFrom: string | null;
}

/** A period recognizePaychecks may read, with its half of the month. */
export interface PatternPeriod {
  key: string;
  half: "A" | "B";
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function near(amount: number, typical: number): boolean {
  return typical > 0 && Math.abs(amount - typical) <= typical * PAYCHECK_TOLERANCE;
}

/**
 * The lines with every late-recorded paycheck moved back to the period it
 * belongs to. `periods` must be consecutive, oldest first, alternating
 * halves (each period's neighbours are the other half). A period with no pay on the account takes one deposit from
 * the period right after it when that period holds two or more deposits,
 * the deposit is within PAYCHECK_TOLERANCE of the empty period's typical
 * paycheck, and what stays behind is still within it of its own period's.
 * Check-in paychecks never move (their period is the one the check-in
 * planned), nor does a deposit in a period of its own. One move per empty
 * period. The typical paycheck of a half is the median single deposit in its
 * periods. Lines outside `periods` pass through unchanged.
 */
export function recognizePaychecks(periods: readonly PatternPeriod[], lines: readonly PaycheckLine[]): RecognizedLine[] {
  const result: RecognizedLine[] = lines.map((line) => ({ ...line, movedFrom: null }));
  const index = new Map(periods.map((period, i) => [period.key, i]));
  const accounts = [...new Set(result.map((line) => line.accountId))];
  for (const accountId of accounts) {
    const own = result.filter((line) => line.accountId === accountId && index.has(line.periodKey));
    const totalOf = (key: string) => own.filter((line) => line.periodKey === key).reduce((sum, line) => sum + line.amount, 0);
    // The typical paycheck of each half: the median single deposit (or
    // check-in paycheck) in that half's periods - not the period totals, which
    // the very period a late paycheck doubled would skew.
    const typical = new Map<"A" | "B", number>();
    for (const half of ["A", "B"] as const) {
      const keys = new Set(periods.filter((period) => period.half === half).map((period) => period.key));
      typical.set(half, median(own.filter((line) => keys.has(line.periodKey) && line.amount > 0).map((line) => line.amount)));
    }
    for (let i = 0; i < periods.length - 1; i += 1) {
      const empty = periods[i];
      const next = periods[i + 1];
      if (totalOf(empty.key) > 0) continue;
      const deposits = own.filter((line) => line.periodKey === next.key && line.kind === "deposit");
      if (deposits.length < 2) continue;
      const nextTotal = totalOf(next.key);
      const candidate = deposits
        .filter((line) => near(line.amount, typical.get(empty.half) ?? 0) && near(nextTotal - line.amount, typical.get(next.half) ?? 0))
        // The earliest such deposit: the one nearest the period it belongs to.
        .sort((a, b) => a.date.getTime() - b.date.getTime())[0];
      if (!candidate) continue;
      candidate.movedFrom = candidate.periodKey;
      candidate.periodKey = empty.key;
    }
  }
  return result;
}

/** One comparable period as the projection read it. */
export interface ProjectedIncomePeriod {
  key: string;
  /** What the period's lines add up to, in the account's currency. */
  received: number;
  /** What the average counted: `received`, or the usual pay when the period was irregular. */
  counted: number;
  /** How many times it counts in the weighted average (newest highest). */
  weight: number;
  /** `received` was off the usual pay (a lone spike, or the oldest period far off the newer ones), so only the usual pay counted. */
  irregular: boolean;
  /** Which way an irregular period was off: "above" (a lone spike, or the oldest far above), "below" (the oldest far below); null when it counted in full. */
  offPattern: "above" | "below" | null;
  lines: RecognizedLine[];
}

/**
 * One account's projected income for a half of the month:
 *   regular  it is paid in this half; `amount` is the weighted average
 *   stopped  it was, but nothing came in the newest STOPPED_AFTER comparable periods: 0
 *   none     nothing in the window at all: 0
 */
export interface AccountIncomeProjection {
  amount: number;
  status: "regular" | "stopped" | "none";
  /** The periods the average read, newest first: from the newest to the account's oldest paying period in the window. Empty unless regular. */
  periods: ProjectedIncomePeriod[];
  /** The newest period with pay, for a stopped source (when it was last paid). */
  lastPaid: string | null;
}

/**
 * The projection for one account from its comparable periods, newest first
 * (`history`: each period's key and recognized lines). See the module
 * comment for the rules.
 */
export function projectAccountIncome(history: ReadonlyArray<{ key: string; lines: readonly RecognizedLine[] }>): AccountIncomeProjection {
  const periods = history.map((period) => ({
    key: period.key,
    lines: [...period.lines],
    received: round2(period.lines.reduce((sum, line) => sum + line.amount, 0)),
  }));
  const oldestPaid = periods.reduce((oldest, period, i) => (period.received > 0 ? i : oldest), -1);
  if (oldestPaid < 0) return { amount: 0, status: "none", periods: [], lastPaid: null };
  const newestPaid = periods.findIndex((period) => period.received > 0);
  if (newestPaid >= STOPPED_AFTER) {
    return { amount: 0, status: "stopped", periods: [], lastPaid: periods[newestPaid].key };
  }
  const active = periods.slice(0, oldestPaid + 1);
  const paying = active.filter((period) => period.received > 0).map((period) => period.received);
  const usual = paying.length >= MIN_PERIODS_FOR_IRREGULAR ? median(paying) : Infinity;
  const n = active.length;
  // A raise repeats; a bonus does not. Only a high period whose comparable
  // neighbours are not high too is irregular, so two periods in a row at the
  // new pay count in full.
  const high = active.map((period) => period.received > usual * IRREGULAR_MULTIPLE);
  // The oldest period against the pay the newer ones agree on (at least two
  // newer periods, every one paid and within PAYCHECK_TOLERANCE of their
  // median): far off it, it counts as that pay.
  const newer = active.slice(0, -1).map((period) => period.received);
  const agreed = median(newer);
  const newerAgree = newer.length >= 2 && newer.every((amount) => amount > 0 && near(amount, agreed));
  const oldest = active[n - 1].received;
  const oldestOff: "above" | "below" | null =
    newerAgree && Math.abs(oldest - agreed) > agreed * OLDEST_OUTLIER_GAP ? (oldest > agreed ? "above" : "below") : null;
  const read: ProjectedIncomePeriod[] = active.map((period, i) => {
    const spike = high[i] && !high[i - 1] && !high[i + 1];
    const outlier = i === n - 1 && oldestOff !== null;
    const irregular = spike || outlier;
    return {
      key: period.key,
      received: period.received,
      counted: outlier ? round2(agreed) : spike ? round2(usual) : period.received,
      weight: n - i,
      irregular,
      offPattern: outlier ? oldestOff : spike ? "above" : null,
      lines: period.lines,
    };
  });
  const weights = read.reduce((sum, period) => sum + period.weight, 0);
  const amount = round2(read.reduce((sum, period) => sum + period.counted * period.weight, 0) / weights);
  return { amount, status: "regular", periods: read, lastPaid: read.find((period) => period.received > 0)?.key ?? null };
}

/**
 * Every account's projection for one half of the month (projectAccountIncome
 * per account), then one rule across accounts: pay that moved. An account
 * whose newest comparable period is empty, while another account received
 * its first pay in the window in that very period, has been replaced - the
 * pay now lands in the new account - so it counts as stopped at once
 * instead of being averaged in with a zero until STOPPED_AFTER empty
 * periods have passed (B8: pay that moved between accounts is not projected
 * in both). `histories` maps each account to its comparable periods, newest
 * first, all over the same walk.
 */
export function projectAccountIncomes(
  histories: ReadonlyMap<string, ReadonlyArray<{ key: string; lines: readonly RecognizedLine[] }>>,
): Map<string, AccountIncomeProjection> {
  const result = new Map<string, AccountIncomeProjection>();
  for (const [accountId, history] of histories) result.set(accountId, projectAccountIncome(history));
  const newcomers = [...result.entries()].filter(
    ([, projection]) => projection.status === "regular" && projection.periods.length === 1 && projection.periods[0].received > 0,
  );
  if (newcomers.length === 0) return result;
  for (const [accountId, projection] of result) {
    if (projection.status !== "regular" || projection.periods.length < 2 || projection.periods[0].received > 0) continue;
    // The new account's pay must be a paycheck of the same order (at least
    // half the old account's usual), so interest landing in a new savings
    // account does not retire a salary that was merely late.
    const usual = median(projection.periods.map((period) => period.received).filter((amount) => amount > 0));
    if (newcomers.some(([other, newcomer]) => other !== accountId && newcomer.periods[0].received >= usual * REPLACED_MIN_SHARE)) {
      result.set(accountId, { amount: 0, status: "stopped", periods: [], lastPaid: projection.lastPaid });
    }
  }
  return result;
}
