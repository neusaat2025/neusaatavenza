/**
 * Rules for biometric punches that need no database: which day each punch
 * belongs to, what a day's punches add up to, and where the next sync starts.
 *
 * Attendance decides overtime and pay, so a day that is not clear goes to HR
 * for review. It is never guessed.
 */
import { localTime, nextDay, zonedInstant } from "./attendance-rules.js";
import { isNightShift, type ShiftRule } from "./shift-rules.js";

export type Direction = "in" | "out" | "unknown";
export interface PunchLike { at: Date; direction: Direction }

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** The longest stretch treated as one day's work (as in HRMS). */
const LONGEST = 16 * HOUR;
/** Without directions, a shorter day is already doubtful. */
const LONGEST_NO_DIRECTION = 14 * HOUR;
/** Coming back in within this time is a break, not new work. */
const BREAK = 4 * HOUR;
/** Taps this close to the check-in are the same tap. */
const SAME_TAP = 5 * MINUTE;
/** How near a night shift's start and end punches must be to look like one. */
const NEAR_SHIFT = 2 * HOUR;

export function localDay(at: Date, zone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
}

/**
 * The attendance day of each punch. Punches must be in time order.
 *
 * With directions, work that runs past midnight stays on the day it started,
 * including breaks. HRMS joined only a check-out to its check-in, so a break
 * split a night shift over two days. A new stretch starts after a gap or 16
 * hours, so a missed punch affects only its own day. A punch without a
 * direction stays on its own date, because the order alone does not show
 * whether it is an entry or an exit.
 */
export function assignDays(punches: readonly PunchLike[], zone: string): string[] {
  let work: { start: number; last: number; day: string } | null = null;
  return punches.map(({ at, direction }) => {
    const time = at.getTime();
    const day = localDay(at, zone);
    if (direction === "unknown") return day;
    const continues: boolean = !!work && time - work.start <= LONGEST && (direction === "out" || time - work.last < BREAK);
    if (!continues) {
      work = direction === "in" ? { start: time, last: time, day } : null;
      return day;
    }
    work!.last = time;
    return work!.day;
  });
}

export type ReviewReason = "missing_check_in" | "too_long" | "too_long_no_direction" | "maybe_night_shift";
export const REVIEW_TEXT: Record<ReviewReason, string> = {
  missing_check_in: "The first punch is a check-out, so the check-in is missing.",
  too_long: "There are more than 16 hours between the first and last punch.",
  too_long_no_direction: "There are 14 hours or more between the first and last punch, and the device did not say which was in or out.",
  maybe_night_shift: "This may be one night shift ending and another starting. The device did not say which punch was in or out.",
};

/** What a day's punches (in time order) add up to, or why somebody must check them. */
export function buildDay(
  punches: readonly PunchLike[], zone: string, shifts: readonly ShiftRule[],
): { checkIn: Date; checkOut: Date | null } | { review: ReviewReason } {
  const first = punches[0]!, last = punches.at(-1)!;
  if (first.direction === "out") return { review: "missing_check_in" };
  const span = last.at.getTime() - first.at.getTime();
  // A second tap, or coming back in, is not leaving. HRMS used the last punch
  // whatever it was, so two taps at the door made a one-minute day.
  if (span <= SAME_TAP || last.direction === "in") return { checkIn: first.at, checkOut: null };
  if (span > LONGEST) return { review: "too_long" };
  if (first.direction === "unknown" || last.direction === "unknown") {
    if (span >= LONGEST_NO_DIRECTION) return { review: "too_long_no_direction" };
    if (shifts.some((s) => looksLikeNightWorker(first.at, last.at, zone, s))) return { review: "maybe_night_shift" };
  }
  return { checkIn: first.at, checkOut: last.at };
}

/** Left near the end of a night shift, then came back near its start the same evening. */
function looksLikeNightWorker(first: Date, last: Date, zone: string, shift: ShiftRule): boolean {
  if (!isNightShift(shift)) return false;
  const day = localDay(first, zone);
  // Both on one date, so a shift ending at midnight is compared with the midnight that starts it.
  const near = (at: Date, time: string) =>
    [day, nextDay(day)].some((d) => Math.abs(at.getTime() - zonedInstant(d, time, zone).getTime()) <= NEAR_SHIFT);
  return localTime(first, zone) < localTime(last, zone) && near(first, shift.endTime) && near(last, shift.startTime);
}

/** Older punches are refused, so a wrong device clock cannot rewrite old attendance. */
export const OLDEST_ACCEPTED = 90 * 24 * HOUR;
/** A little ahead is fine: device clocks drift. */
export const FUTURE_ALLOWED = 10 * MINUTE;

const OVERLAP = 6 * HOUR;
const FULL_CHECK = 7 * 24 * HOUR;
const FULL_CHECK_EVERY = 24 * HOUR;

/**
 * Where the agent should start reading. Every run re-reads the last 6 hours, as
 * in HRMS. Once a day it re-reads 7 days. Several devices share one eSSL
 * database, so a device that was offline can add punches long after the newer
 * punches from the others were synced, and HRMS never read those.
 */
export function syncStart(
  state: { lastPunchAt: Date | null; lastFullCheckAt: Date | null }, now: Date,
): { from: Date; full: boolean } {
  const oldest = now.getTime() - OLDEST_ACCEPTED + HOUR;
  const full = !state.lastPunchAt || !state.lastFullCheckAt || now.getTime() - state.lastFullCheckAt.getTime() >= FULL_CHECK_EVERY;
  const recent = (state.lastPunchAt?.getTime() ?? now.getTime()) - OVERLAP;
  const from = full ? Math.min(recent, now.getTime() - FULL_CHECK) : recent;
  return { from: new Date(Math.max(from, oldest)), full };
}
