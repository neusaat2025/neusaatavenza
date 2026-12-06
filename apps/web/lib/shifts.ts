/** Client for shifts and overtime (`apps/api/src/routes/hr-shifts.ts`). Days are "YYYY-MM-DD", times "HH:mm". */
import { api } from "./apiClient";
import type { Named } from "./hr";
import type { LeaveStatus } from "./leave";

export interface Shift {
  id: string; name: string; code: string; startTime: string; endTime: string;
  actualHours: number; minHours: number; graceMinutes: number; isActive: boolean; nightShift: boolean;
}
export interface OvertimeStep {
  level: number; status: LeaveStatus; decisionNote: string | null; decidedAt: string | null; approver: string; decidedBy: string | null;
}
export interface Overtime {
  id: string; user: Named & { employeeCode: string | null }; workedDate: string; totalHours: number;
  /** True when the hours came from attendance when the claim was made. */
  hoursVerified: boolean;
  /** What attendance says now. */
  attendanceHours: number | null;
  thresholdHours: number; overtimeHours: number; rate: number; notes: string | null;
  status: LeaveStatus; currentLevel: number; waitingFor: { id: string | null; name: string } | null; steps: OvertimeStep[];
}
export interface OvertimeSettings { thresholdHours: number; rate: number; approvalLevels: number; approvers: Array<Named & { active: boolean }> }
export interface OvertimeDecision { decision: "approved" | "rejected"; level: number; note?: string }

type Paged<T> = { total: number; page: number; pageSize: number; items: T[] };
const post = (body: object) => ({ method: "POST" as const, body });

export const shifts = {
  list: () => api<{ items: Shift[] }>("/hr-shifts"),
  save: (id: string | null, body: object) => api<{ shift: Shift }>(id ? `/hr-shifts/${id}` : "/hr-shifts", { method: id ? "PATCH" : "POST", body }),
  remove: (id: string) => api(`/hr-shifts/${id}`, { method: "DELETE" }),
};

export const overtime = {
  settings: () => api<{ settings: OvertimeSettings }>("/hr-shifts/overtime-settings"),
  saveSettings: (body: object) => api<{ settings: OvertimeSettings }>("/hr-shifts/overtime-settings", { method: "PUT", body }),
  people: () => api<{ items: Named[] }>("/hr-shifts/overtime-people"),
  all: (query: { status?: string; page: number; pageSize: number }) => api<Paged<Overtime>>("/hr-shifts/overtime", { query }),
  mine: () => api<{ items: Overtime[]; rules: { thresholdHours: number; rate: number } }>("/hr-my-overtime"),
  suggestions: () => api<{ items: Array<{ date: string; workedHours: number; overtimeHours: number }> }>("/hr-my-overtime/suggestions"),
  approvals: () => api<{ items: Overtime[] }>("/hr-my-overtime/approvals"),
  claim: (body: object) => api<{ claim: Overtime }>("/hr-my-overtime", post(body)),
  decide: (id: string, body: OvertimeDecision, asHr: boolean) =>
    api<{ claim: Overtime }>(`${asHr ? "/hr-shifts/overtime" : "/hr-my-overtime"}/${id}/decision`, post(body)),
};
