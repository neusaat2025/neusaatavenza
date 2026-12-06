/**
 * Shift and overtime rules that need no database.
 *
 * Shift times are "HH:mm" on the company's clock. A shift that ends at or before
 * its start runs into the next morning. HRMS kept a separate night-shift flag,
 * which could contradict the times, so it is worked out here instead.
 */
import { nextDay, zonedInstant } from "./attendance-rules.js";

export interface ShiftRule {
  id: string;
  code: string;
  startTime: string;
  endTime: string;
  /** Standard length. Time past it is "beyond shift". */
  actualHours: number;
  /** Fewer worked hours than this is flagged on a present day. */
  minHours: number;
  graceMinutes: number;
}

export interface ShiftMatch {
  shift: ShiftRule;
  /** Minutes after the start, or 0 within the grace period. */
  lateMinutes: number;
  isLessHours: boolean;
  /** Hours past the shift's standard length. These can be claimed as overtime. */
  beyondShiftHours: number;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const round2 = (n: number) => Math.round(n * 100) / 100;

export const isNightShift = (s: Pick<ShiftRule, "startTime" | "endTime">) => s.endTime <= s.startTime;

function dayBefore(day: string): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) - 24 * HOUR).toISOString().slice(0, 10);
}

/**
 * The shift that overlaps the worked time most, as in HRMS, or null when none
 * does. On a tie, the one whose start and end are nearest.
 *
 * Each shift is tried starting the day before, the same day and the day after
 * the check-in. The day after matters for somebody who checks in at 23:45 for a
 * shift that starts at midnight.
 */
export function detectShift(
  day: string, checkIn: Date, checkOut: Date, status: string, zone: string, shifts: readonly ShiftRule[],
): ShiftMatch | null {
  let best: { shift: ShiftRule; start: number; overlap: number; distance: number } | null = null;
  for (const shift of shifts) {
    for (const startDay of [dayBefore(day), day, nextDay(day)]) {
      const start = zonedInstant(startDay, shift.startTime, zone).getTime();
      const end = zonedInstant(isNightShift(shift) ? nextDay(startDay) : startDay, shift.endTime, zone).getTime();
      const overlap = Math.min(checkOut.getTime(), end) - Math.max(checkIn.getTime(), start);
      if (overlap <= 0) continue; // HRMS gave a shift even when nothing overlapped
      const distance = Math.abs(checkIn.getTime() - start) + Math.abs(checkOut.getTime() - end);
      const better = !best || overlap > best.overlap ||
        (overlap === best.overlap && (distance < best.distance || (distance === best.distance && shift.code < best.shift.code)));
      if (better) best = { shift, start, overlap, distance };
    }
  }
  if (!best) return null;

  const worked = (checkOut.getTime() - checkIn.getTime()) / HOUR;
  const late = Math.floor((checkIn.getTime() - best.start) / MINUTE);
  return {
    shift: best.shift,
    lateMinutes: late > best.shift.graceMinutes ? late : 0,
    // A half day is short on purpose, so it is not flagged.
    isLessHours: status === "present" && worked < best.shift.minHours,
    beyondShiftHours: round2(Math.max(0, worked - best.shift.actualHours)),
  };
}

/** For a day without a shift: the hours above the company's daily limit. */
export const overtimeHours = (worked: number, threshold: number) => round2(Math.max(0, worked - threshold));

/**
 * Who approves, in order. `null` is the reporting manager, looked up when it is
 * needed, so a claim follows the person to a new manager. The chosen people
 * fill the levels that are left. With nobody at all, one level remains for HR.
 */
export function approvalChain(
  input: { managerId: string | null; levels: number; additional: readonly string[]; claimantId: string },
): Array<{ approverId: string | null; byManager: boolean }> {
  const chain: Array<{ approverId: string | null; byManager: boolean }> = [];
  if (input.managerId) chain.push({ approverId: null, byManager: true });
  const used = new Set([input.claimantId, input.managerId]);
  for (const id of input.additional) {
    if (chain.length >= input.levels) break;
    if (used.has(id)) continue;
    used.add(id);
    chain.push({ approverId: id, byManager: false });
  }
  return chain.length ? chain : [{ approverId: null, byManager: false }];
}
