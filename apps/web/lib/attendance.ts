/** Client for the attendance API (`apps/api/src/routes/hr-attendance.ts`). Days are "YYYY-MM-DD", times "HH:mm". */
import { api } from "./apiClient";

export type AttendanceStatus = "present" | "absent" | "half_day" | "on_leave" | "holiday";
export type Expected = { kind: "holiday"; name: string } | { kind: "leave"; halfDay: boolean } | { kind: "weekly_off" } | null;
export interface Person { id: string; name: string; employeeCode: string }
export interface DayRecord {
  id: string; userId: string; date: string; status: AttendanceStatus; checkIn: string | null; checkOut: string | null;
  workedHours: number | null; source: "manual" | "excel_upload" | "biometric" | "field"; notes: string | null;
  /** The next four are empty unless the plan has shifts and one matched. */
  shift: { id: string; code: string; name: string } | null; lateMinutes: number; isLessHours: boolean; beyondShiftHours: number;
}
export interface RegisterRow { user: Person; record: DayRecord | null; expected: Expected; offDayWork: boolean }
export interface DayTotals { people: number; present: number; half_day: number; absent: number; on_leave: number; holiday: number; notMarked: number; offToday: number }
export interface MonthCounts { present: number; halfDays: number; absent: number; onLeave: number; holidays: number; hours: number; notMarked: number }
export interface MonthRow extends MonthCounts { user: Person }
export interface MyDay { date: string; record: DayRecord | null; expected: Expected; offDayWork: boolean }
export interface UploadRow { userId: string; date: string; status: AttendanceStatus; checkIn: string | null; checkOut: string | null }
export interface UploadResult { added: number; updated: number; unchanged: number; problems: Array<{ row: number; message: string }>; problemCount: number }
export interface TemplatePerson extends Person { joiningDate: string; exitDate: string | null }

type Paged<T> = { total: number; page: number; pageSize: number; items: T[] };

export const attendance = {
  day: (query: { date: string; q?: string; page: number; pageSize: number }) =>
    api<Paged<RegisterRow> & { date: string; today: string; totals: DayTotals }>("/hr-attendance/day", { query }),
  month: (query: { month: string; q?: string; page: number; pageSize: number }) =>
    api<Paged<MonthRow> & { month: string; today: string }>("/hr-attendance/month", { query }),
  template: (from: string, to: string) => api<{ people: TemplatePerson[]; records: DayRecord[] }>("/hr-attendance/template", { query: { from, to } }),
  mark: (body: { userId: string; date: string; status: AttendanceStatus; checkIn: string | null; checkOut: string | null; notes: string | null }) =>
    api<{ record: DayRecord; replaced: boolean }>("/hr-attendance", { method: "POST", body }),
  edit: (id: string, body: { status: AttendanceStatus; checkIn: string | null; checkOut: string | null; notes: string | null }) =>
    api<{ record: DayRecord }>(`/hr-attendance/${id}`, { method: "PATCH", body }),
  remove: (id: string) => api(`/hr-attendance/${id}`, { method: "DELETE" }),
  upload: (records: UploadRow[], preview: boolean) => api<UploadResult>("/hr-attendance/upload", { method: "POST", body: { records, preview } }),
  mine: (month?: string) => api<{ month: string; today: string; joiningDate: string; summary: MonthCounts; days: MyDay[] }>("/hr-my-attendance", { query: { month } }),
};

export const ATTENDANCE_LABEL: Record<AttendanceStatus, string> = {
  present: "Present", absent: "Absent", half_day: "Half day", on_leave: "On leave", holiday: "Holiday",
};
export const ATTENDANCE_STATUSES = Object.keys(ATTENDANCE_LABEL) as AttendanceStatus[];
export const ATTENDANCE_TONE: Record<AttendanceStatus, "success" | "danger" | "warning" | "info" | "neutral"> = {
  present: "success", absent: "danger", half_day: "warning", on_leave: "info", holiday: "neutral",
};
/** Statuses that take times. */
export const WORKED: AttendanceStatus[] = ["present", "half_day"];

export function expectedText(e: Expected): string | null {
  if (!e) return null;
  if (e.kind === "holiday") return `Holiday: ${e.name}`;
  if (e.kind === "leave") return e.halfDay ? "Approved half-day leave" : "On approved leave";
  return "Weekly off";
}

/** Claims use quarter hours, from half an hour. Rounded down, so nothing is claimed that was not worked. */
export const quarterHours = (h: number) => Math.max(0.5, Math.floor(h * 4) / 4);
export const hours = (h: number | null) => (h === null ? "—" : `${Number.isInteger(h) ? h : h.toFixed(2).replace(/0$/, "")} h`);

/** "2027-03" as "March 2027". */
export const monthName = (month: string) =>
  new Date(`${month}-01T00:00:00Z`).toLocaleDateString("en-IN", { month: "long", year: "numeric", timeZone: "UTC" });

export const shiftMonth = (month: string, by: number) => {
  const d = new Date(`${month}-01T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + by);
  return d.toISOString().slice(0, 7);
};
