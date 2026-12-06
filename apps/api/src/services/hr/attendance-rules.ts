/**
 * Attendance rules that need no database: times, hours and the day's status.
 *
 * Times arrive as "HH:mm" on the company's clock, never as full timestamps, so
 * a browser in another time zone cannot shift them. They are stored as instants.
 */

export const STATUSES = ["present", "absent", "half_day", "on_leave", "holiday"] as const;
export type AttendanceStatus = (typeof STATUSES)[number];
/** The statuses that mean the person worked, so times make sense. */
export const WORKED: readonly AttendanceStatus[] = ["present", "half_day"];

export const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const HOUR = 3_600_000;

/** The instant at which the clock in `zone` shows `day` and `time`. Also right across a DST change. */
export function zonedInstant(day: string, time: string, zone: string): Date {
  const wanted = Date.parse(`${day}T${time}:00Z`);
  let instant = wanted;
  for (let i = 0; i < 3; i++) {
    const shown = wallClock(new Date(instant), zone);
    const adjustment = wanted - shown;
    instant += adjustment;
    if (!adjustment) break;
  }
  return new Date(instant);
}

/** "HH:mm" as the clock in `zone` showed it at `instant`. */
export function localTime(instant: Date, zone: string): string {
  return new Date(wallClock(instant, zone)).toISOString().slice(11, 16);
}

const clocks = new Map<string, Intl.DateTimeFormat>();
function wallClock(instant: Date, zone: string): number {
  let f = clocks.get(zone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-GB", {
      timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
    });
    clocks.set(zone, f);
  }
  const p = Object.fromEntries(f.formatToParts(instant).map((x) => [x.type, x.value]));
  return Date.UTC(+p.year!, +p.month! - 1, +p.day!, +p.hour!, +p.minute!, +p.second!);
}

export type DayInput = { day: string; status: AttendanceStatus; checkIn?: string | null; checkOut?: string | null };
export type DayProblem = { code: string; message: string; field: "status" | "checkIn" | "checkOut" };
export type ShapedDay = { checkIn: Date | null; checkOut: Date | null; workedHours: number | null };

/**
 * Turns the entered day into what is stored, or says what is wrong.
 *
 * As in HRMS, a check-out earlier than the check-in is the next morning (a night
 * shift). Unlike HRMS, the same time twice is refused rather than counted as 24
 * hours, and times on a day nobody worked are refused rather than kept.
 */
export function shapeDay(input: DayInput, zone: string, { needCheckIn }: { needCheckIn: boolean }): ShapedDay | DayProblem {
  const checkIn = input.checkIn || null;
  const checkOut = input.checkOut || null;
  if (!WORKED.includes(input.status)) {
    if (checkIn || checkOut) return { code: "TIMES_NOT_ALLOWED", message: "Times are only for present or half day.", field: checkIn ? "checkIn" : "checkOut" };
    return { checkIn: null, checkOut: null, workedHours: null };
  }
  if (!checkIn) {
    if (checkOut) return { code: "CHECK_IN_REQUIRED", message: "Enter the check-in time as well as the check-out time.", field: "checkIn" };
    if (needCheckIn) return { code: "CHECK_IN_REQUIRED", message: "Enter the check-in time for present or half day.", field: "checkIn" };
    return { checkIn: null, checkOut: null, workedHours: null };
  }
  if (!TIME.test(checkIn)) return { code: "BAD_TIME", message: "Enter the check-in time as HH:mm, for example 09:30.", field: "checkIn" };
  if (checkOut && !TIME.test(checkOut)) return { code: "BAD_TIME", message: "Enter the check-out time as HH:mm, for example 18:00.", field: "checkOut" };
  if (checkOut === checkIn) return { code: "SAME_TIMES", message: "The check-out time is the same as the check-in time.", field: "checkOut" };

  const start = zonedInstant(input.day, checkIn, zone);
  if (!checkOut) return { checkIn: start, checkOut: null, workedHours: null };
  const outDay = checkOut < checkIn ? nextDay(input.day) : input.day;
  const end = zonedInstant(outDay, checkOut, zone);
  return { checkIn: start, checkOut: end, workedHours: Math.round(((end.getTime() - start.getTime()) / HOUR) * 100) / 100 };
}

export const isProblem = (r: ShapedDay | DayProblem): r is DayProblem => "code" in r;

export function nextDay(day: string): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
}

/** Every day of a "YYYY-MM" month, first to last. */
export function monthDays(month: string): string[] {
  const [y, m] = month.split("-").map(Number) as [number, number];
  const count = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return Array.from({ length: count }, (_, i) => `${month}-${String(i + 1).padStart(2, "0")}`);
}

/** What a day was expected to be when nothing is marked. */
export type Expected = { kind: "holiday"; name: string } | { kind: "leave"; halfDay: boolean } | { kind: "weekly_off" } | null;

export function expectedFor(day: string, ctx: {
  workingDays: number[]; holidays: Map<string, string>; leave: Map<string, boolean>;
}): Expected {
  const holiday = ctx.holidays.get(day);
  if (holiday) return { kind: "holiday", name: holiday };
  if (ctx.leave.has(day)) return { kind: "leave", halfDay: ctx.leave.get(day)! };
  if (!ctx.workingDays.includes(new Date(`${day}T00:00:00Z`).getUTCDay())) return { kind: "weekly_off" };
  return null;
}

/** Approved leave as day -> half day. A day off inside a long leave is still a day off. */
export function leaveDays(requests: Array<{ startDate: string; endDate: string; halfDay: unknown }>, from: string, to: string): Map<string, boolean> {
  const days = new Map<string, boolean>();
  for (const r of requests) {
    for (let d = r.startDate < from ? from : r.startDate; d <= r.endDate && d <= to; d = nextDay(d)) {
      // A full day wins over a half day on the same date.
      days.set(d, (days.get(d) ?? true) && !!r.halfDay);
    }
  }
  return days;
}

export type MonthCounts = {
  present: number; halfDays: number; absent: number; onLeave: number; holidays: number; hours: number;
  /** Working days so far with nothing marked and no holiday or approved leave. */
  notMarked: number;
};

export function countMonth(days: Array<{ status: AttendanceStatus | null; workedHours: number | null; expected: Expected; counted: boolean }>): MonthCounts {
  const c: MonthCounts = { present: 0, halfDays: 0, absent: 0, onLeave: 0, holidays: 0, hours: 0, notMarked: 0 };
  for (const d of days) {
    if (!d.counted) continue;
    if (d.status === "present") c.present++;
    else if (d.status === "half_day") c.halfDays++;
    else if (d.status === "absent") c.absent++;
    else if (d.status === "on_leave") c.onLeave++;
    else if (d.status === "holiday") c.holidays++;
    else if (!d.expected) c.notMarked++;
    c.hours += d.workedHours ?? 0;
  }
  c.hours = Math.round(c.hours * 100) / 100;
  return c;
}
