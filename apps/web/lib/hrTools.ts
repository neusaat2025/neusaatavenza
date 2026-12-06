/**
 * Clients for HR roles, documents, employee import, reactivation approval and
 * reporting lines (Phase 4 part 4). The API is in apps/api/src/routes/hr-*.ts.
 */
import { api, apiBlob, apiForm } from "./apiClient";
import type { Named } from "./hr";
import { usePermStore } from "@/stores/permStore";

export type Level = "read" | "write" | "full";
export interface HrRole { id: string; name: string; description: string | null; isActive: boolean; members: number; permissions: Partial<Record<string, Level>> }
export const ROLE_MODULES: Array<{ id: string; label: string; hint: string }> = [
  { id: "hr_employees", label: "Employees", hint: "Records, documents, import and status for everyone" },
  { id: "hr_setup", label: "HR setup", hint: "Departments, grades, locations and ID series" },
  { id: "hr_leave", label: "Leave management", hint: "Requests, balances, policies and holidays" },
  { id: "hr_attendance", label: "Attendance", hint: "Everyone's days and the Excel upload" },
  { id: "hr_shifts", label: "Shifts and overtime", hint: "Shifts and everyone's overtime claims. Full can also change the overtime rules" },
  { id: "hr_biometric", label: "Biometric devices", hint: "Connections, device codes and days to check. Only admins can make keys" },
  { id: "hr_field_attendance", label: "Field attendance", hint: "Field days and decisions about them. Full can also change the settings" },
  { id: "hr_ctc_components", label: "Salary components", hint: "The parts a salary is made of. Full can also delete them" },
  { id: "hr_compensation", label: "Compensation", hint: "Everyone's salary except their own to change" },
  { id: "hr_payroll", label: "Payroll", hint: "Pay runs and everyone's payslips. Approving also needs the owner or the payroll approver" },
  { id: "hr_tax", label: "Tax", hint: "Everyone's tax declarations and proofs. Change: verify and review. Full: the tax settings" },
  { id: "hr_recruitment", label: "Recruitment", hint: "Jobs, applications and interviews. Change: open and publish jobs, move applications, schedule interviews. Full: also cancel jobs" },
  { id: "hr_offers", label: "Offer Letters", hint: "Offers to candidates. Change: draft, mark sent and record the answer. Full: also revoke" },
  { id: "hr_onboarding", label: "Onboarding", hint: "New joiners. Change: move stages, link the employee, checklist. Full: also cancel" },
  { id: "hr_offboarding", label: "Exits", hint: "Resignations and other exits. Change: start, clearances, settlement, exit interview. Full: complete (ends the employment) or cancel" },
  { id: "hr_licences", label: "Licences", hint: "Licences and certifications. Change: add, renew and switch off. Full: also delete a record added by mistake" },
  { id: "hr_statutory", label: "Statutory Registers", hint: "Monthly PF, ESI, professional tax and TDS registers from approved payslips. Read: on screen, PAN masked. Full: download with full PAN" },
  { id: "hr_appraisals", label: "Appraisals", hint: "Cycles and everyone's reviews. Change: start reviews and do the HR steps. Full: also the manager step when the reviewer cannot" },
  { id: "hr_wage_register", label: "Wage register", hint: "Wage workers' monthly wages. With approval on, approving also needs the owner or the wage approver" },
  { id: "hr_reports", label: "HR reports", hint: "Reports for the screens above that the role also covers" },
];
export const LEVEL_LABEL: Record<Level, string> = { read: "View", write: "Change", full: "Full" };

export const hrRoles = {
  list: () => api<{ items: HrRole[] }>("/hr-roles"),
  save: (id: string | null, body: object) => api<{ role: HrRole }>(id ? `/hr-roles/${id}` : "/hr-roles", { method: id ? "PATCH" : "POST", body }),
  remove: (id: string) => api(`/hr-roles/${id}`, { method: "DELETE" }),
  members: (id: string) => api<{ items: Array<Named & { email: string; role: string }> }>(`/hr-roles/${id}/members`),
  ofPerson: (userId: string) => api<{ roleIds: string[]; warehouse: boolean }>(`/hr-roles/people/${userId}`),
  setForPerson: (userId: string, roleIds: string[]) => api<{ roleIds: string[] }>(`/hr-roles/people/${userId}`, { method: "PUT", body: { roleIds } }),
};

export type DocumentCategory = "identity" | "address" | "education" | "experience" | "salary" | "tax" | "offer" | "contract" | "policy" | "other" | "photo";
export const CATEGORY_LABEL: Record<DocumentCategory, string> = {
  identity: "Identity", address: "Address", education: "Education", experience: "Experience", salary: "Salary",
  tax: "Tax", offer: "Offer letter", contract: "Contract", policy: "Policy", other: "Other", photo: "Passport photo",
};

/** The newest passport photo that is an image, shown on the employee record (HRMS passport_photo_path). */
export function latestPhoto<T extends { category: string; mimeType: string; createdAt: string }>(items: readonly T[]): T | null {
  return items
    .filter((d) => d.category === "photo" && d.mimeType.startsWith("image/"))
    .reduce<T | null>((best, d) => (!best || d.createdAt > best.createdAt ? d : best), null);
}
export interface HrDocument {
  id: string; userId: string; user?: Named; category: DocumentCategory; title: string; description: string | null; fileName: string;
  fileSize: number; mimeType: string; expiresAt: string | null; isVerified: boolean; createdAt: string;
}
/** Own documents go through /hr-self; somebody else's through /hr-employees. */
const docBase = (own: boolean) => (own ? "/hr-self/documents" : "/hr-employees/documents");

export const documents = {
  list: (userId: string | null) => api<{ items: HrDocument[] }>(userId ? `/hr-employees/${userId}/documents` : "/hr-self/documents"),
  add: (userId: string | null, form: FormData) =>
    apiForm<{ document: HrDocument }>(userId ? `/hr-employees/${userId}/documents` : "/hr-self/documents", form),
  edit: (id: string, own: boolean, body: object) => api<{ document: HrDocument }>(`${docBase(own)}/${id}`, { method: "PATCH", body }),
  remove: (id: string, own: boolean) => api(`${docBase(own)}/${id}`, { method: "DELETE" }),
  expiring: (days: number) => api<{ today: string; items: HrDocument[] }>("/hr-employees/documents/expiring", { query: { days } }),
  file: (id: string, own: boolean) => apiBlob(`${docBase(own)}/${id}/file`),
  /** Opened in a new tab through a short-lived object URL, so the token never goes in a link. */
  open: async (id: string, own: boolean) => {
    const blob = await apiBlob(`${docBase(own)}/${id}/file`);
    const url = URL.createObjectURL(blob);
    window.open(url, "_blank", "noopener");
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  },
};

export interface ImportResult {
  ready: number; newUsers: number; existingUsers: number; problems: Array<{ row: number; message: string }>; problemCount: number;
  created: Array<{ userId: string; name: string; invited: boolean }>;
}
export const employeeImport = (rows: Array<Record<string, string>>, preview: boolean) =>
  api<ImportResult>("/hr-employees/import", { method: "POST", body: { rows, preview } });

export interface Reactivation {
  id: string; user: Named & { employeeCode: string | null }; fromStatus: string; reason: string;
  status: "pending" | "approved" | "rejected" | "cancelled"; decisionNote: string | null; createdAt: string;
  requestedBy: Named; approver: Named;
}
export const reactivations = {
  mine: () => api<{ items: Reactivation[] }>("/hr-reactivations/mine"),
  all: (status?: string) => api<{ items: Reactivation[] }>("/hr-reactivations", { query: { status } }),
  decide: (id: string, body: { decision: "approved" | "rejected"; note?: string }) => api(`/hr-reactivations/${id}/decision`, { method: "POST", body }),
  cancel: (id: string) => api(`/hr-reactivations/${id}/cancel`, { method: "POST", body: {} }),
  settings: () => api<{ enabled: boolean; approver: (Named & { active: boolean }) | null }>("/hr-reactivations/settings"),
  saveSettings: (body: { enabled: boolean; approverId: string | null }) =>
    api<{ enabled: boolean; approver: (Named & { active: boolean }) | null }>("/hr-reactivations/settings", { method: "PUT", body }),
};

export interface ChartPerson {
  id: string; name: string; email: string; designation: string | null; managerId: string | null;
  employeeCode: string; onLeave: boolean; department: Named | null;
}
export const orgChart = () => api<{ me: string | null; people: ChartPerson[] }>("/hr-self/org-chart");

export const fileSize = (bytes: number) => (bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);

/** Handles this People module for the whole company: a company admin, or a custom HR role (as the API decides). */
export const useCompanyHr = (module: string) => usePermStore((s) => s.companyHr.includes(module));

/* ---------------------------------------------------- dashboard and reports */

export interface DayCounts { present: number; halfDay: number; absent: number; onLeave: number; workFromHome: number; dayOff: number; notMarked: number }
export interface Birthday { id: string; name: string; designation: string | null; day: number }
export interface UpcomingHoliday { date: string; name: string; type: string }
export interface HrDashboard {
  today: string;
  me: null | {
    name: string;
    attendance: { present: number; halfDays: number; absent: number; onLeave: number } | null;
    leave: { waiting: number; balances: Array<{ leaveType: string; remaining: number | null; entitlement: number | null }> } | null;
    manager: (Named & { designation: string | null }) | null;
    reports: Array<Named & { designation: string | null }>;
    holidays: UpcomingHoliday[];
    birthdays: Birthday[];
  };
  team: null | { people: number; today: DayCounts | null; leaveWaiting: number };
  /** Active licences expired or inside their warning days; null without Licences access. */
  licencesToRenew: number | null;
  company: null | {
    people: number; today?: DayCounts; holidays: UpcomingHoliday[];
    onLongLeave?: number; byType?: Record<string, number>; joinedThisMonth?: number; leftThisMonth?: number;
    departments?: Array<{ name: string; count: number }>;
    waiting?: { reactivations: number; unverifiedDocuments: number; expiringDocuments: number };
    birthdays?: Birthday[];
    week?: Array<{ day: string; present: number; halfDay: number; absent: number; onLeave: number }>;
    leaveWaiting?: number; compOffWaiting?: number;
    recentLeave?: Array<{ id: string; leaveType: string; startDate: string; endDate: string; days: number; status: string; user: Named }>;
  };
}
export const hrDashboard = () => api<HrDashboard>("/hr-dashboard");

export type HrFilter = "month" | "range" | "year" | "status" | "department";
export interface HrReportEntry {
  id: string; name: string; description: string; group: "Employees" | "Leave" | "Attendance"; module: string;
  filters: HrFilter[]; statusOptions?: Array<{ value: string; label: string }>;
  columns: Array<{ key: string; header: string; type?: string }>;
}
export interface HrReportQuery { month?: string; from?: string; to?: string; year?: string; status?: string; departmentId?: string }
export const hrReports = {
  list: () => api<{ items: HrReportEntry[] }>("/hr-reports"),
  run: (id: string, query: HrReportQuery) =>
    api<{ total: number; truncated: boolean; rows: Array<Record<string, unknown>>; period: { from: string; to: string; month?: string; year: number } }>(`/hr-reports/${id}`, { query: { ...query } }),
  /** Saved through a short-lived object URL, so the token never goes in a link. */
  download: async (id: string, query: HrReportQuery, format: "xlsx" | "pdf", fileName: string) => {
    const qs = new URLSearchParams(Object.entries({ ...query, format }).filter(([, v]) => v) as Array<[string, string]>).toString();
    const blob = await apiBlob(`/hr-reports/${id}/download?${qs}`);
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = fileName; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  },
};
