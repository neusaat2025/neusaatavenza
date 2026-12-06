/** Client for the wage register (`apps/api/src/routes/hr-wage-register.ts`) and wage workers. */
import { api, apiBlob } from "./apiClient";

export type WageStatus = "generated" | "pending_approval" | "approved" | "paid" | "cancelled";
export const WAGE_STATUS_LABEL: Record<WageStatus, string> = {
  generated: "Generated", pending_approval: "Waiting for approval", approved: "Approved", paid: "Paid", cancelled: "Cancelled",
};
export const WAGE_STATUS_TONE: Record<WageStatus, "warning" | "info" | "brand" | "success" | "neutral"> = {
  generated: "warning", pending_approval: "info", approved: "brand", paid: "success", cancelled: "neutral",
};
export const SOURCE_LABEL: Record<string, string> = {
  manual: "Entered by HR", excel_upload: "Uploaded", biometric: "Device", field: "Field day", unknown: "Other",
};

type By = { name: string | null; at: string } | null;
export interface WageEntry {
  id: string; month: number; year: number; status: WageStatus;
  user: { id: string; name: string; employeeCode: string | null; location: string | null; currentRate: number | null };
  daysWorked: number; dailyRate: number; grossAmount: number; sourceBreakdown: Record<string, number>;
  periodStart: string; periodEnd: string; rejectionNote: string | null; submitted: By; approved: By; paid: By;
}
export interface WageTotals {
  month: number; year: number; periodStart: string; periodEnd: string; activeWorkers: number;
  counts: Record<WageStatus, number>; totals: { grossAmount: number; daysWorked: number };
}
export interface WageSettings {
  approval: boolean; hoursRule: boolean; fullDayHours: number; halfDayHours: number; belowHalfIsHalf: boolean;
  approver: { id: string; name: string; active: boolean } | null;
  /** With approval off, anybody who can change the register approves. */
  canApprove: boolean;
}
export interface GenerateResult {
  generated: number; next: string | null; periodStart: string; periodEnd: string;
  skipped: Array<{ userId: string; name: string; employeeCode: string; status: WageStatus }>;
  errors: Array<{ userId: string; name: string; employeeCode: string; message: string }>;
}
export type WageAction = "submit" | "approve" | "reject" | "pay" | "cancel" | "reopen";

export const wages = {
  settings: () => api<WageSettings>("/hr-wage-register/settings"),
  saveSettings: (body: object) => api<WageSettings>("/hr-wage-register/settings", { method: "PUT", body }),
  summary: (month: number, year: number) => api<WageTotals>("/hr-wage-register/summary", { query: { month, year } }),
  list: (query: { month: number; year: number; status?: string; q?: string; page: number; pageSize: number }) =>
    api<{ items: WageEntry[]; total: number; page: number; pageSize: number }>("/hr-wage-register", { query }),
  generate: (body: { month: number; year: number; after?: string; userIds?: string[] }) => api<GenerateResult>("/hr-wage-register/generate", { method: "POST", body }),
  act: (body: { action: WageAction; ids: string[]; note?: string }) => api<{ updated: number }>("/hr-wage-register/status", { method: "POST", body }),
  sheet: (body: { month: number; year: number; ids?: string[] }) => apiBlob("/hr-wage-register/export", { method: "POST", body }),
  addWorker: (body: object) => api<{ employee: { id: string; name: string; employeeCode: string } }>("/hr-employees/wage-workers", { method: "POST", body }),
};

/** "Device 12 · Entered by HR 3", the HRMS source breakdown in words. */
export function sourceText(breakdown: Record<string, number>) {
  return Object.entries(breakdown)
    .filter(([k, v]) => k !== "under_min_hours" && v > 0)
    .map(([k, v]) => `${SOURCE_LABEL[k] ?? k} ${v}`)
    .join(" · ");
}
