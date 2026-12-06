/**
 * What each day of the pay period adds to the payslip. No database here.
 *
 * Attendance is counted exactly as HRMS counts it, in its two ways:
 *  - most people: every mark on a working day of the week, then the holidays;
 *  - field staff: each date counts once, so a holiday is only a holiday, and
 *    days that still need HR stop payroll.
 *
 * Approved leave is the owner's change (2026-12-01): it counts without HR also
 * marking the day. It is kept apart from attendance because HRMS pays a full
 * month to people with no attendance. If one day of leave counted as
 * attendance, those people would be paid for that day and weekly offs only.
 */

export type PayStatus = "present" | "absent" | "half_day" | "on_leave" | "holiday";

export interface PayDay {
  /** YYYY-MM-DD */
  date: string;
  status: PayStatus | null;
  /** Approved leave, as part of the day: 0, 0.5 or 1. Working from home counts as paid. */
  paidLeave: number;
  /** Approved leave without pay (LWP). */
  unpaidLeave: number;
  /** Company and location holidays on this date. HRMS counts each one. */
  holidays: number;
  /** What the field day's check says, when there is a field day. */
  field: { outcome: string; reason: string | null; stale: boolean } | null;
  /** A device's punches are waiting for HR. */
  deviceReview: boolean;
}

export interface PayDayNote { date: string; reason: string }

/** These stop payroll for that person until they are put right. */
export const BLOCKING: Record<string, string> = {
  field_review: "HR must decide about the field day.",
  field_recheck: "Something about the field day changed, and it has not been checked again yet.",
  field_check_failed: "The field day could not be checked.",
  holiday_not_in_calendar: "The day is marked as a holiday, but it is not in the holiday list.",
};
/** Shown, but payroll can run. */
export const ADVISORY: Record<string, string> = {
  field_waiting: "The field day has not passed its checks, so it is not paid.",
  device_review: "Device punches need HR to check them.",
  not_marked: "Nothing is marked, so the day is not paid.",
};

const onWorkingDay = (date: string, workingDays: readonly number[]) => workingDays.includes(new Date(`${date}T00:00:00Z`).getUTCDay());

/**
 * Splits approved leave into halves of the day, so half a day of one kind and
 * half of another can share a date. Paid leave wins if two ever overlap.
 */
export function leaveOn(date: string, requests: ReadonlyArray<{ startDate: string; endDate: string; halfDay: string | null; leaveType: string }>) {
  const halves: Array<"paid" | "unpaid" | null> = [null, null];
  for (const r of requests) {
    if (date < r.startDate || date > r.endDate) continue;
    const kind = r.leaveType === "LWP" ? "unpaid" : "paid";
    for (const i of r.halfDay === "first_half" ? [0] : r.halfDay === "second_half" ? [1] : [0, 1]) if (halves[i] !== "paid") halves[i] = kind;
  }
  const part = (kind: "paid" | "unpaid") => halves.filter((h) => h === kind).length / 2;
  return { paidLeave: part("paid"), unpaidLeave: part("unpaid") };
}

export function countPayDays(days: readonly PayDay[], workingDays: readonly number[], fieldStaff: boolean) {
  const attendance = { present_days: 0, half_days: 0, leave_days: 0, absent_days: 0 };
  /** `change` is added to the days HRMS would pay. `unpaid` can never be paid. */
  const approvedLeave = { change: 0, unpaid: 0 };
  const blocking: PayDayNote[] = [];
  const advisory: PayDayNote[] = [];
  let holidays = 0;

  for (const d of days) {
    const working = onWorkingDay(d.date, workingDays);
    const stop = !fieldStaff ? null
      : d.field?.stale ? "field_recheck"
      : d.field?.outcome === "review" ? "field_review"
      : d.field?.reason === "calculation_failed" ? "field_check_failed"
      : working && !d.holidays && d.status === "holiday" ? "holiday_not_in_calendar" : null;
    if (stop) blocking.push({ date: d.date, reason: stop });
    if (!working) continue;

    if (d.holidays) {
      holidays += fieldStaff ? 1 : d.holidays;
      if (fieldStaff) continue;
    }
    if (d.status === "present") attendance.present_days++;
    else if (d.status === "half_day") attendance.half_days++;
    else if (d.status === "on_leave") attendance.leave_days++;
    else if (d.status === "absent") attendance.absent_days++;
    if (d.holidays) {
      // The holiday already pays for the day.
      if (d.status === "on_leave") approvedLeave.change--;
      continue;
    }

    if (d.status === "half_day") {
      const paid = Math.min(0.5, d.paidLeave);
      approvedLeave.change += paid;
      approvedLeave.unpaid += Math.min(0.5 - paid, d.unpaidLeave);
    } else if (d.status === "on_leave") {
      // HRMS pays the whole day. The part that is approved LWP is not paid.
      approvedLeave.change -= d.unpaidLeave;
      approvedLeave.unpaid += d.unpaidLeave;
    } else if (d.status !== "present") {
      approvedLeave.change += d.paidLeave;
      approvedLeave.unpaid += d.unpaidLeave;
    }

    if (d.status === null && d.paidLeave + d.unpaidLeave < 1) {
      advisory.push({ date: d.date, reason: d.deviceReview ? "device_review" : fieldStaff && d.field?.outcome === "waiting" ? "field_waiting" : "not_marked" });
      // As in HRMS, a day nobody recorded is an absent day for field staff.
      if (fieldStaff && !d.paidLeave && !d.unpaidLeave) attendance.absent_days++;
    }
  }
  const recorded = Object.values(attendance).some((n) => n > 0);
  return {
    attendance, holidays, approvedLeave, blocking,
    // With nothing recorded, the full month is paid, so unmarked days do not matter.
    advisory: recorded || fieldStaff ? advisory : [],
  };
}
export type PayDayCounts = ReturnType<typeof countPayDays>;
