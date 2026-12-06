/**
 * The periods a sales target is set and measured over.
 *
 * Pure: no database, no clock of its own. Everything here turns a date into the
 * window it belongs to, or a stored key back into that window, so the rest of
 * the feature never does calendar arithmetic by hand.
 *
 * Two decisions are load-bearing and easy to get wrong:
 *
 * **The year is fiscal, not calendar.** An Indian pharma company runs April to
 * March, so "Q1" means Apr–Jun and "FY2026" means Apr 2026 to Mar 2027. Treating
 * quarters as Jan–Mar would put every target in the wrong bucket and, worse,
 * would look right to anyone who did not check.
 *
 * **Boundaries are Indian local time, not UTC.** Order timestamps are instants;
 * a month ends at midnight IST, which is 18:30 UTC the day before. Computing the
 * window in UTC would push every order placed after half past six on the last
 * evening of the month into the next month's achievement — a quiet error that
 * only ever shows up as a target narrowly missed.
 */

export type TargetPeriodType = "monthly" | "quarterly" | "yearly";

export const TARGET_PERIOD_TYPES: readonly TargetPeriodType[] = [
  "monthly",
  "quarterly",
  "yearly",
] as const;

/**
 * India is UTC+5:30 and has no daylight saving, ever — so a fixed offset is
 * exact here in a way it would not be for most zones, and avoids a timezone
 * library for arithmetic that is otherwise trivial. The rest of the platform
 * already assumes this (field-day sessions stamp `Asia/Kolkata` outright).
 */
const IST_OFFSET_MS = 330 * 60 * 1000;

/** The month a fiscal year opens in. April, for India. */
export const DEFAULT_FISCAL_START_MONTH = 4;

export interface TargetPeriod {
  type: TargetPeriodType;
  /**
   * Stable, sortable, and what gets stored: `2026-04`, `FY2026-Q1`, `FY2026`.
   *
   * Sortable matters — period lists are ordered by this, and a key like
   * `Apr-2026` would sort August before April.
   */
  key: string;
  /** Inclusive. The first instant of the period. */
  start: Date;
  /**
   * **Exclusive.** The first instant of the *next* period.
   *
   * Half-open on purpose: an inclusive end is how the last day of a period gets
   * counted twice, or missed entirely depending on which comparison the caller
   * reaches for. Every achievement query is `>= start AND < end`.
   */
  end: Date;
  /** What a person reads: `Apr 2026`, `Q1 FY2026-27`, `FY2026-27`. */
  label: string;
}

const MONTHS = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];

/** The UTC instant at which a given IST calendar day begins. */
function istDayStart(year: number, month: number, day = 1): Date {
  // `Date.UTC` handles month overflow (month 13 becomes January of the next
  // year), which is what makes the "add three months" arithmetic below safe
  // without a special case at the year boundary.
  return new Date(Date.UTC(year, month - 1, day) - IST_OFFSET_MS);
}

/** The IST calendar fields of an instant. */
function istParts(date: Date): { year: number; month: number } {
  const shifted = new Date(date.getTime() + IST_OFFSET_MS);
  return { year: shifted.getUTCFullYear(), month: shifted.getUTCMonth() + 1 };
}

/**
 * The fiscal year a calendar month belongs to.
 *
 * With an April start, January to March belong to the fiscal year that opened
 * the *previous* calendar year — which is the off-by-one this function exists to
 * stop each caller rediscovering.
 */
export function fiscalYearOf(
  year: number,
  month: number,
  fiscalStartMonth: number = DEFAULT_FISCAL_START_MONTH,
): number {
  return month >= fiscalStartMonth ? year : year - 1;
}

/** How a fiscal year is written in India: `FY2026-27`. */
function fiscalLabel(fiscalYear: number, fiscalStartMonth: number): string {
  if (fiscalStartMonth === 1) return `FY${fiscalYear}`;
  const next = String((fiscalYear + 1) % 100).padStart(2, "0");
  return `FY${fiscalYear}-${next}`;
}

/** The period of the given type that contains [date]. */
export function periodFor(
  type: TargetPeriodType,
  date: Date,
  fiscalStartMonth: number = DEFAULT_FISCAL_START_MONTH,
): TargetPeriod {
  const { year, month } = istParts(date);

  if (type === "monthly") {
    return {
      type,
      key: `${year}-${String(month).padStart(2, "0")}`,
      start: istDayStart(year, month),
      end: istDayStart(year, month + 1),
      label: `${MONTHS[month - 1]} ${year}`,
    };
  }

  const fiscalYear = fiscalYearOf(year, month, fiscalStartMonth);
  const fiscalStart = istDayStart(fiscalYear, fiscalStartMonth);

  if (type === "yearly") {
    return {
      type,
      key: `FY${fiscalYear}`,
      start: fiscalStart,
      end: istDayStart(fiscalYear + 1, fiscalStartMonth),
      label: fiscalLabel(fiscalYear, fiscalStartMonth),
    };
  }

  // Months elapsed since the fiscal year opened, 0-11, then grouped in threes.
  const monthsIn = (month - fiscalStartMonth + 12) % 12;
  const quarter = Math.floor(monthsIn / 3) + 1;
  const quarterStartMonth = fiscalStartMonth + (quarter - 1) * 3;
  return {
    type,
    key: `FY${fiscalYear}-Q${quarter}`,
    start: istDayStart(fiscalYear, quarterStartMonth),
    end: istDayStart(fiscalYear, quarterStartMonth + 3),
    label: `Q${quarter} ${fiscalLabel(fiscalYear, fiscalStartMonth)}`,
  };
}

/**
 * Rebuild a period from a stored key, or null when the key is not one.
 *
 * Null rather than a guess: a key that cannot be parsed means a target row whose
 * window is unknown, and inventing a window would silently measure it against
 * the wrong months.
 */
export function periodFromKey(
  key: string,
  fiscalStartMonth: number = DEFAULT_FISCAL_START_MONTH,
): TargetPeriod | null {
  const monthly = /^(\d{4})-(\d{2})$/.exec(key);
  if (monthly) {
    const year = Number(monthly[1]);
    const month = Number(monthly[2]);
    if (month < 1 || month > 12) return null;
    // Built from a date inside the window, so there is one construction path
    // and the key round-trips by definition.
    return periodFor("monthly", istDayStart(year, month), fiscalStartMonth);
  }

  const quarterly = /^FY(\d{4})-Q([1-4])$/.exec(key);
  if (quarterly) {
    const fiscalYear = Number(quarterly[1]);
    const quarter = Number(quarterly[2]);
    const startMonth = fiscalStartMonth + (quarter - 1) * 3;
    return periodFor("quarterly", istDayStart(fiscalYear, startMonth), fiscalStartMonth);
  }

  const yearly = /^FY(\d{4})$/.exec(key);
  if (yearly) {
    return periodFor("yearly", istDayStart(Number(yearly[1]), fiscalStartMonth), fiscalStartMonth);
  }

  return null;
}

/** Whether an instant falls inside a period. Half-open, as `end` promises. */
export function periodContains(period: TargetPeriod, date: Date): boolean {
  const time = date.getTime();
  return time >= period.start.getTime() && time < period.end.getTime();
}

/** The period before or after this one. */
export function periodOffset(period: TargetPeriod, steps: number, fiscalStartMonth: number = DEFAULT_FISCAL_START_MONTH): TargetPeriod {
  const { year, month } = istParts(period.start);
  const stride = period.type === "monthly" ? 1 : period.type === "quarterly" ? 3 : 12;
  return periodFor(period.type, istDayStart(year, month + steps * stride), fiscalStartMonth);
}

/**
 * A window of periods around a date, for the picker.
 *
 * Past periods stay selectable because targets are often entered late, and a
 * finished period still has to be readable on the dashboard.
 */
export function periodsAround(
  type: TargetPeriodType,
  date: Date,
  { back = 6, forward = 6 }: { back?: number; forward?: number } = {},
  fiscalStartMonth: number = DEFAULT_FISCAL_START_MONTH,
): TargetPeriod[] {
  const current = periodFor(type, date, fiscalStartMonth);
  const out: TargetPeriod[] = [];
  for (let step = -back; step <= forward; step++) {
    out.push(periodOffset(current, step, fiscalStartMonth));
  }
  return out;
}

/**
 * How far through a period we are, 0 to 1.
 *
 * The dashboard needs it to answer the only question that makes a mid-period
 * number meaningful: not "have they hit it" but "are they on course". A rep at
 * 40% on the third of the month is ahead; the same 40% on the twenty-eighth is
 * not, and a bar alone cannot tell them apart.
 */
export function periodElapsedFraction(period: TargetPeriod, now: Date = new Date()): number {
  const total = period.end.getTime() - period.start.getTime();
  if (total <= 0) return 1;
  const done = now.getTime() - period.start.getTime();
  if (done <= 0) return 0;
  if (done >= total) return 1;
  return done / total;
}

/** How many finished periods stay selectable, for reading progress. */
export const PAST_PERIODS: Record<TargetPeriodType, number> = { monthly: 12, quarterly: 4, yearly: 1 };
/** Targets can be planned this many fiscal years past the current one. */
export const PLANNING_YEARS_AHEAD = 3;

/**
 * Every period that can be picked or uploaded: the recent past, then each
 * period up to the end of the fiscal year three years after the current one.
 *
 * Worked out from today, so the list rolls forward on its own — in April a new
 * fiscal year appears at the far end without anyone adding it.
 */
export function availablePeriods(
  type: TargetPeriodType,
  now: Date,
  fiscalStartMonth: number = DEFAULT_FISCAL_START_MONTH,
): TargetPeriod[] {
  const { year, month } = istParts(now);
  const horizon = istDayStart(fiscalYearOf(year, month, fiscalStartMonth) + PLANNING_YEARS_AHEAD + 1, fiscalStartMonth).getTime();
  const current = periodFor(type, now, fiscalStartMonth);
  const out: TargetPeriod[] = [];
  for (let step = -PAST_PERIODS[type]; ; step++) {
    const period = periodOffset(current, step, fiscalStartMonth);
    if (period.start.getTime() >= horizon) break;
    out.push(period);
  }
  return out;
}
