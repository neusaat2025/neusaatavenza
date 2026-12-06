/** Client for field attendance (`apps/api/src/routes/hr-field-attendance.ts`). Days are "YYYY-MM-DD", times "HH:mm". */
import { api } from "./apiClient";
import type { AttendanceStatus, DayRecord, Person } from "./attendance";

export type FieldOutcome = "counted" | "waiting" | "review" | "kept";
export interface FieldShift { id: string; name: string; code: string; minHours: number }
export interface FieldSettings {
  enabled: boolean; from: string | null; shift: (FieldShift & { ready: boolean }) | null; shifts: FieldShift[];
  today: string; earliestFrom: string;
  /** People whose days still go to a separate HRMS. */
  linkedElsewhere: number;
}
export interface FieldDay {
  id: string; date: string; outcome: FieldOutcome; reason: string | null; reasonText: string | null; details: string[];
  user: Person; workType: string | null;
  /** Time the app recorded. Not the hours given in attendance. */
  actualMinutes: number; verifiedKm: number; completedCalls: number; canCount: boolean;
  attendance: { status: AttendanceStatus; source: DayRecord["source"]; workedHours: number | null; checkIn: string | null; checkOut: string | null } | null;
  decision: { by: string; at: string; note: string | null } | null;
}

type Paged<T> = { total: number; page: number; pageSize: number; items: T[] };
const base = "/hr-field-attendance";

export const fieldAttendance = {
  settings: () => api<{ settings: FieldSettings }>(`${base}/settings`),
  saveSettings: (body: { enabled: boolean; from?: string; shiftId?: string }) => api<{ settings: FieldSettings }>(`${base}/settings`, { method: "PUT", body }),
  days: (query: { from: string; to: string; outcome?: string; q?: string; page: number }) =>
    api<Paged<FieldDay> & { totals: Record<FieldOutcome, number> }>(base, { query: { ...query, pageSize: 25 } }),
  reviews: (page: number) => api<Paged<FieldDay>>(`${base}/reviews`, { query: { page, pageSize: 25 } }),
  decide: (id: string, body: { decision: "use_field" | "keep"; reason: string; note: string }) => api(`${base}/${id}/decision`, { method: "POST", body }),
  check: (from: string, to: string) => api<{ checked: number; failed: number; more: boolean }>(`${base}/check`, { method: "POST", body: { from, to } }),
};

export const OUTCOME_LABEL: Record<FieldOutcome, string> = { counted: "Counted", waiting: "Waiting", review: "HR to check", kept: "Other record kept" };
export const OUTCOME_TONE = { counted: "success", waiting: "neutral", review: "warning", kept: "info" } as const;
export const SOURCE_LABEL: Record<DayRecord["source"], string> = {
  manual: "entered by hand", excel_upload: "uploaded from Excel", biometric: "from device", field: "from field day",
};

export const duration = (minutes: number) => `${Math.floor(minutes / 60)} h ${minutes % 60} min`;

export function checkedText(r: { checked: number; failed: number; more: boolean }): string {
  if (!r.checked) return "There are no field days to check in these dates";
  const days = `${r.checked} ${r.checked === 1 ? "day" : "days"} checked`;
  const failed = r.failed ? `, ${r.failed} could not be checked and will be tried again` : "";
  return `${days}${failed}${r.more ? ". There are more, so check again to continue" : ""}`;
}
