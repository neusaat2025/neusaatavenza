/** Client for the leave API (`apps/api/src/routes/hr-leave.ts`). Dates are plain "YYYY-MM-DD". */
import { api } from "./apiClient";
import { fmtDay, type Named } from "./hr";

export type LeaveType = "CL" | "SL" | "EL" | "ML" | "PL" | "CO" | "LWP" | "WFH";
export type HolidayType = "public" | "company" | "restricted" | "optional";
export type WorkType = "extra_day" | "holiday" | "off_day";
export type LeaveStatus = "pending" | "approved" | "rejected" | "cancelled";
export type HalfDay = "first_half" | "second_half";

export interface LeaveBalance {
  leaveType: LeaveType; policyName: string | null; available: boolean; allowedNow: boolean;
  accrual: "annual" | "monthly" | null; minDays: number; maxDays: number | null; noticeDays: number;
  /** These three are null for leave without pay, which has no limit. */
  entitlement: number | null; accrued: number | null; remaining: number | null;
  pending: number; used: number; adjustment: number;
  /** Comp-off earned that year. */
  credited: number;
}
export interface Revocation { id: string; reason: string; status: LeaveStatus; decisionNote: string | null }
export interface LeaveRequest {
  id: string; user: Named; leaveType: LeaveType; startDate: string; endDate: string; halfDay: HalfDay | null; days: number;
  reason: string; status: LeaveStatus; decisionNote: string | null; revocations: Revocation[];
  /** A manager or admin applied for this person. */
  appliedForThem: boolean;
  /** Only in the company list. Null means no working manager, so an admin decides. */
  approverName?: string | null;
}
export interface Holiday { id: string; date: string; name: string; type: HolidayType; description: string | null; workLocation?: Named | null }
export interface HolidayInput { date: string; name: string; type: HolidayType; description: string | null }
export interface HolidaySync { added: number; updated: number; removed: number; removedHolidays: Array<{ date: string; name: string }> }
export interface CompOff {
  id: string; user: Named; workedDate: string; hoursWorked: number; workType: WorkType; days: number;
  leaveType: LeaveType; expiresAt: string; notes: string | null; status: LeaveStatus; decisionNote: string | null;
}
export interface BalanceSheet { today: string; year: number; balances: LeaveBalance[] }
export interface MyLeave extends BalanceSheet { requests: LeaveRequest[]; holidays: Array<Pick<Holiday, "id" | "date" | "name">> }
export interface TeamLeave { id: string; user: Named; startDate: string; endDate: string; halfDay: HalfDay | null; status: LeaveStatus }
export interface LeavePolicy {
  id: string; name: string; code: string; leaveType: LeaveType; annualQuota: number; accrual: "annual" | "monthly"; prorateOnJoining: boolean;
  minDays: number; maxDays: number | null; noticeDays: number; gradeIds: string[]; departmentIds: string[]; isActive: boolean;
  carryForwardLimit: number; encashmentAllowed: boolean; applicableFrom: string | null; description: string | null;
}
export interface LeaveSettings {
  workingDays: number[]; prorationEnabled: boolean; joiningCutoffDay: number; probationRestricted: boolean; probationTypes: LeaveType[];
  probationCompOff: boolean; compOffExpiryMonths: number; compOffAutoApprove: boolean; compOffLeaveType: LeaveType;
  notifyAdminsOnApply: boolean; notifySkipLevel: boolean; approvalRecipientIds: string[];
}
export interface Decision { decision: "approved" | "rejected"; note?: string }

const post = (body: object = {}) => ({ method: "POST" as const, body });
/** An approver uses their own list; an admin uses the company list. */
const decisionBase = (asAdmin: boolean) => (asAdmin ? "/hr-leave/requests" : "/hr-my-leave/approvals");

export const leave = {
  mine: (year?: number) => api<MyLeave>("/hr-my-leave", { query: { year } }),
  preview: (query: { startDate: string; endDate: string; halfDay?: string; userId?: string }) => api<{ days: number }>("/hr-my-leave/preview", { query }),
  apply: (body: object) => api("/hr-my-leave/requests", post(body)),
  cancel: (id: string) => api(`/hr-my-leave/requests/${id}/cancel`, post()),
  takeBack: (id: string, reason: string) => api(`/hr-my-leave/requests/${id}/revocation`, post({ reason })),
  people: () => api<{ items: Named[] }>("/hr-my-leave/people"),
  balancesOf: (userId: string, year: number) => api<BalanceSheet>(`/hr-my-leave/people/${userId}/balances`, { query: { year } }),
  myCompOff: () => api<{ items: CompOff[] }>("/hr-my-leave/comp-off"),
  compOffSuggestions: () => api<{ items: Array<{ date: string; workedHours: number | null; reason: string }> }>("/hr-my-leave/comp-off/suggestions"),
  claimCompOff: (body: object) => api<{ compOff: CompOff }>("/hr-my-leave/comp-off", post(body)),
  decideCompOff: (id: string, body: Decision, asAdmin: boolean) => api(`${decisionBase(asAdmin)}/comp-off/${id}/decision`, post(body)),
  approvals: () => api<{ items: LeaveRequest[]; compOffs: CompOff[] }>("/hr-my-leave/approvals"),
  team: (from: string, to: string) => api<{ items: TeamLeave[] }>("/hr-my-leave/team", { query: { from, to } }),
  decide: (id: string, body: Decision, asAdmin: boolean) => api(`${decisionBase(asAdmin)}/${id}/decision`, post(body)),
  decideTakeBack: (id: string, body: Decision, asAdmin: boolean) => api(`${decisionBase(asAdmin)}/revocations/${id}/decision`, post(body)),

  all: (query: { status?: string; page: number; pageSize: number }) =>
    api<{ total: number; page: number; pageSize: number; items: LeaveRequest[] }>("/hr-leave/requests", { query }),
  allCompOff: (query: { status?: string; page: number; pageSize: number }) =>
    api<{ total: number; page: number; pageSize: number; items: CompOff[] }>("/hr-leave/comp-off", { query }),
  reopen: (id: string) => api(`/hr-leave/requests/${id}/reopen`, post()),
  balances: (userId: string, year: number) => api<BalanceSheet>(`/hr-leave/balances/${userId}`, { query: { year } }),
  adjust: (userId: string, body: object) => api<BalanceSheet>(`/hr-leave/balances/${userId}/adjustments`, post(body)),
  policies: () => api<{ items: LeavePolicy[] }>("/hr-leave/policies"),
  savePolicy: (id: string | null, body: object) => api(id ? `/hr-leave/policies/${id}` : "/hr-leave/policies", { method: id ? "PATCH" : "POST", body }),
  deletePolicy: (id: string) => api(`/hr-leave/policies/${id}`, { method: "DELETE" }),
  holidays: (year: number) => api<{ items: Holiday[] }>("/hr-leave/holidays", { query: { year } }),
  addHoliday: (body: object) => api("/hr-leave/holidays", post(body)),
  updateHoliday: (id: string, body: object) => api(`/hr-leave/holidays/${id}`, { method: "PATCH", body }),
  syncHolidays: (body: { year: number; workLocationId: string | null; holidays: HolidayInput[]; preview: boolean }) =>
    api<HolidaySync>("/hr-leave/holidays/sync", post(body)),
  deleteHoliday: (id: string) => api(`/hr-leave/holidays/${id}`, { method: "DELETE" }),
  settings: () => api<LeaveSettings>("/hr-leave/settings"),
  saveSettings: (body: LeaveSettings) => api<LeaveSettings>("/hr-leave/settings", { method: "PUT", body }),
};

export const LEAVE_LABEL: Record<LeaveType, string> = {
  CL: "Casual leave", SL: "Sick leave", EL: "Earned leave", ML: "Maternity leave", PL: "Paternity leave",
  CO: "Comp-off", LWP: "Leave without pay", WFH: "Work from home",
};
export const LEAVE_TYPES = Object.keys(LEAVE_LABEL) as LeaveType[];
export const HOLIDAY_LABEL: Record<HolidayType, string> = { public: "Public", company: "Company", restricted: "Restricted", optional: "Optional" };
export const HOLIDAY_TYPES = Object.keys(HOLIDAY_LABEL) as HolidayType[];
export const WORK_TYPE_LABEL: Record<WorkType, string> = { extra_day: "Extra work on a working day", holiday: "Holiday", off_day: "Weekly off" };
export const LEAVE_STATUS_LABEL: Record<LeaveStatus, string> = { pending: "Waiting", approved: "Approved", rejected: "Rejected", cancelled: "Cancelled" };
export const LEAVE_STATUS_TONE: Record<LeaveStatus, "warning" | "success" | "danger" | "neutral"> = {
  pending: "warning", approved: "success", rejected: "danger", cancelled: "neutral",
};
export const HALF_DAY_LABEL: Record<HalfDay, string> = { first_half: "first half", second_half: "second half" };

export const dayCount = (n: number) => `${n} ${n === 1 ? "day" : "days"}`;

export function leaveDates(r: { startDate: string; endDate: string; halfDay: HalfDay | null }): string {
  if (r.startDate !== r.endDate) return `${fmtDay(r.startDate)} to ${fmtDay(r.endDate)}`;
  return r.halfDay ? `${fmtDay(r.startDate)}, ${HALF_DAY_LABEL[r.halfDay]}` : fmtDay(r.startDate);
}

export const waitingRevocation = (r: { revocations: Revocation[] }) => r.revocations.find((v) => v.status === "pending");
