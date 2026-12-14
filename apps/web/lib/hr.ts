/** Client for the native HRMS API (`apps/api/src/routes/hr.ts`). */
import { api, ApiError } from "./apiClient";

export type EmploymentStatus = "active" | "on_leave" | "inactive" | "terminated";
export type EmploymentType = "full_time" | "part_time" | "contract" | "intern" | "wage";
export type MasterKind = "departments" | "divisions" | "grades" | "locations" | "categories";
export interface Named { id: string; name: string }

/**
 * Whether the person can sign in, from their account (API `signInOf`):
 * on; off (switched off); review (a compliance case, decided in Access
 * Reviews); none (a wage worker, who never signs in).
 */
export type SignInState = "on" | "off" | "review" | "none";
export interface SignIn { state: SignInState; caseId: string | null }

export interface EmployeeSummary {
  /** Null for a wage worker, who has no email and never signs in. */
  id: string; name: string; email: string | null; role: string; designation: string | null;
  managerId: string | null; manager: Named | null;
  employeeCode: string; status: EmploymentStatus; employmentType: EmploymentType; joiningDate: string;
  department: Named | null; workLocation: Named | null;
  signIn: SignIn;
  /** Only in a single record, not the list. */
  phone?: string | null;
}

/** Text fields of the full record. Identity and bank numbers arrive masked. */
export type EmployeeTextField =
  | "gender" | "maritalStatus" | "bloodGroup" | "nationality" | "fatherName" | "motherName" | "spouseName"
  | "address" | "city" | "state" | "pincode" | "permanentAddress"
  | "emergencyContactName" | "emergencyContactRelation" | "emergencyContactPhone" | "previousEmployer"
  | "bankName" | "bankBranch" | "bankIfsc" | "uanNumber" | "esiNumber"
  | "aadhaar" | "pan" | "bankAccount" | "statusReason";
export type EmployeeDateField = "probationEndDate" | "confirmationDate" | "contractEndDate" | "exitDate" | "dateOfBirth";

export interface EmployeeRecord
  extends EmployeeSummary, Record<EmployeeTextField, string | null>, Record<EmployeeDateField, string | null> {
  externallyManaged: boolean;
  categoryId: string | null; departmentId: string | null; divisionId: string | null; gradeId: string | null; workLocationId: string | null;
  category: Named | null; division: Named | null; grade: (Named & { level: number }) | null;
  wfhLeaveEligible: boolean;
  noticePeriodDays: number; totalExperienceYears: number | null;
  /** Wage workers only: rupees a day. */
  dailyWageRate: number | null;
  /** Salaried, or commission-based with a minimum wage their month is topped up to. */
  payBasis: PayBasis;
  minimumMonthlyWage: number | null;
}

export type PayBasis = "salaried" | "commission" | "agent";
export const PAY_BASIS_LABEL: Record<PayBasis, string> = {
  salaried: "Salaried",
  commission: "Commission-based (topped up to the minimum wage)",
  agent: "Commission agent (paid outside payroll)",
};
export const PAY_BASIS_OPTIONS = (["salaried", "commission", "agent"] as const).map((value) => ({ value, label: PAY_BASIS_LABEL[value] }));
/** Becoming an agent, or no longer one, needs a reason: it takes the person in or out of payroll. */
export const needsPayBasisReason = (before: string | undefined, after: string | undefined) => !!before && !!after && before !== after && (before === "agent" || after === "agent");

/** Admins get the whole record; managers get work details of their own team. */
export type EmployeeDetail = { access: "full"; employee: EmployeeRecord } | { access: "team"; employee: EmployeeSummary };

export interface MasterItem extends Named {
  isActive: boolean; employeeCount?: number;
  code?: string; prefix?: string; level?: number; nextSequence?: number;
  minSalary?: number | null; maxSalary?: number | null;
  address?: string | null; city?: string | null; state?: string | null; pincode?: string | null;
}

export interface EmployeePage { total: number; page: number; pageSize: number; items: EmployeeSummary[] }
export interface StatusChange { from: EmploymentStatus; to: EmploymentStatus; movedReports: number; newManagerId: string | null }

export const hr = {
  list: (query: Record<string, string | number | undefined>) => api<EmployeePage>("/hr-employees", { query }),
  get: (id: string) => api<EmployeeDetail>(`/hr-employees/${id}`),
  create: (body: object) => api<EmployeeDetail>("/hr-employees", { method: "POST", body }),
  update: (id: string, body: object) => api<EmployeeDetail>(`/hr-employees/${id}`, { method: "PATCH", body }),
  setStatus: (id: string, body: object) => api<(EmployeeDetail & { change: StatusChange; approvalRequired?: false }) | { approvalRequired: true; requestId: string }>(`/hr-employees/${id}/status`, { method: "POST", body }),
  restoreSignIn: (id: string, reason: string) => api<EmployeeDetail>(`/hr-employees/${id}/restore-sign-in`, { method: "POST", body: { reason } }),
  changeEmail: (id: string, email: string, reason: string) => api<EmployeeDetail>(`/hr-employees/${id}/email`, { method: "POST", body: { email, reason } }),
  remove: (id: string, reason: string) => api<{ deleted: true }>(`/hr-employees/${id}/delete`, { method: "POST", body: { reason } }),
  ifsc: (code: string) => api<BankBranch>(`/hr-employees/ifsc/${encodeURIComponent(code.trim().toUpperCase())}`),
  reveal: (id: string) => api<Record<"aadhaar" | "pan" | "bankAccount", string | null>>(`/hr-employees/${id}/reveal`, { method: "POST", body: {} }),
  candidates: () => api<{ items: Array<Named & { email: string; role: string }> }>("/hr-employees/candidates"),
  managers: () => api<{ items: Array<Named & { designation: string | null }> }>("/hr-employees/managers"),
  master: (kind: MasterKind, activeOnly = false) => api<{ items: MasterItem[] }>(`/hr-setup/${kind}`, { query: activeOnly ? { active: "true" } : undefined }),
  saveMaster: (kind: MasterKind, id: string | null, body: object) =>
    api(id ? `/hr-setup/${kind}/${id}` : `/hr-setup/${kind}`, { method: id ? "PATCH" : "POST", body }),
  deleteMaster: (kind: MasterKind, id: string) => api(`/hr-setup/${kind}/${id}`, { method: "DELETE" }),
  me: () => api<{ employee: EmployeeRecord }>("/hr-self/profile"),
  updateMe: (body: object) => api<{ employee: EmployeeRecord }>("/hr-self/profile", { method: "PATCH", body }),
};

export interface BankBranch { ifsc: string; bank: string; branch: string; city: string | null; state: string | null; address: string | null }

/** The sign-in role, in the words the Users page uses. */
export const ROLE_LABEL: Record<string, string> = { super_admin: "Super Admin", admin: "Admin", manager: "Manager", mr: "MR", employee: "Office employee" };

export function signInLabel(signIn: SignIn): string {
  switch (signIn.state) {
    case "on": return "Can sign in";
    case "off": return "Sign-in off";
    case "review": return signIn.caseId ? `Compliance review ${signIn.caseId}` : "Compliance review";
    case "none": return "No sign-in";
  }
}
export const SIGN_IN_TONE: Record<SignInState, "success" | "neutral" | "warning"> = { on: "success", off: "neutral", review: "warning", none: "neutral" };

/**
 * Restore sign-in fixes only a record that is active while its sign-in is
 * off. An inactive record comes back through Change status; a compliance lock
 * through Access Reviews.
 */
export const canRestoreSignIn = (e: { status: EmploymentStatus; signIn: SignIn }) => e.status === "active" && e.signIn.state === "off";

export const isIfsc = (v: string) => /^[A-Z]{4}0[A-Z0-9]{6}$/.test(v.trim().toUpperCase());

export const STATUS_LABEL: Record<EmploymentStatus, string> = { active: "Active", on_leave: "On long leave", inactive: "Inactive", terminated: "Terminated" };
export const STATUS_TONE: Record<EmploymentStatus, "success" | "info" | "neutral" | "danger"> = { active: "success", on_leave: "info", inactive: "neutral", terminated: "danger" };
export const TYPE_LABEL: Record<EmploymentType, string> = { full_time: "Full time", part_time: "Part time", contract: "Contract", intern: "Intern", wage: "Wage worker" };
/** The types an employee who signs in can have. Wage workers are added on their own. */
export const STAFF_TYPE_OPTIONS = (["full_time", "part_time", "contract", "intern"] as const).map((value) => ({ value, label: TYPE_LABEL[value] }));

/** Calendar dates are stored as UTC midnight, so read them in UTC or they can show a day early. */
export const fmtDay = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" }) : "—";

export const errorText = (e: unknown, fallback = "Something went wrong. Please try again.") => (e instanceof ApiError ? e.message : fallback);

/** Form values, as strings, for the fields an admin can edit. Numbers kept encrypted start empty. */
export const SECRET_FIELDS = ["aadhaar", "pan", "bankAccount"] as const;
const NUMBER_FIELDS = ["noticePeriodDays", "totalExperienceYears", "dailyWageRate", "minimumMonthlyWage"];
const YES_NO_FIELDS = ["wfhLeaveEligible"];

export function toForm(record: object, keys: readonly string[]): Record<string, string> {
  return Object.fromEntries(
    keys.map((k) => {
      const v = (record as Record<string, unknown>)[k];
      if (v === null || v === undefined || (SECRET_FIELDS as readonly string[]).includes(k)) return [k, ""];
      return [k, k.endsWith("Date") || k === "dateOfBirth" ? String(v).slice(0, 10) : String(v)];
    }),
  );
}

/**
 * Only what changed. An untouched encrypted number is left out, so saving other
 * fields can never overwrite it with its mask. Required values are left out when
 * blank; optional ones are cleared.
 */
export function changedFields(before: Record<string, string>, after: Record<string, string>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(after)) {
    if (value === before[key]) continue;
    const blank = value.trim() === "";
    if (blank && ["name", "joiningDate", "employmentType", "noticePeriodDays", "dailyWageRate", "payBasis", "payBasisReason"].includes(key)) continue;
    out[key] = YES_NO_FIELDS.includes(key) ? value === "true" : blank ? null : NUMBER_FIELDS.includes(key) ? Number(value) : value;
  }
  return out;
}
