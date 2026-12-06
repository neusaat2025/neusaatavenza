/** Client for income tax (`apps/api/src/routes/hr-tax.ts`): settings, declarations and proofs. */
import { api } from "./apiClient";

export type DeclarationStatus = "draft" | "submitted" | "verified" | "rejected";
export const DECL_STATUS_LABEL: Record<DeclarationStatus, string> = { draft: "Draft", submitted: "Waiting for verification", verified: "Verified", rejected: "Rejected" };
export const DECL_STATUS_TONE: Record<DeclarationStatus, "neutral" | "info" | "success" | "danger"> = { draft: "neutral", submitted: "info", verified: "success", rejected: "danger" };

/** HRMS's declaration columns. */
export const DECLARED = ["section80c", "section80d", "section80e", "section80g", "section80tta", "hraExemption", "ltaClaimed", "homeLoanInterest", "homeLoanPrincipal", "npsContribution"] as const;
export type Declared = (typeof DECLARED)[number];
export const DECLARED_LABEL: Record<Declared, string> = {
  section80c: "Section 80C", section80d: "Section 80D", section80e: "Section 80E", section80g: "Section 80G", section80tta: "Section 80TTA",
  hraExemption: "HRA exemption", ltaClaimed: "LTA exemption", homeLoanInterest: "Home loan interest (24b)", homeLoanPrincipal: "Home loan principal", npsContribution: "NPS (80CCD(1B))",
};
/** The section codes HRMS's form puts in those columns. Others go in "other deductions". */
export const SECTION_COLUMN: Record<string, Declared> = {
  "80C": "section80c", "80D": "section80d", "80E": "section80e", "80G": "section80g", "80TTA": "section80tta",
  HRA: "hraExemption", LTA: "ltaClaimed", "24B": "homeLoanInterest", NPS: "npsContribution",
};

export interface Band { incomeFrom: number; incomeTo: number | null }
export interface Slab extends Band { taxRate: number }
export interface Surcharge extends Band { surchargeRate: number }
export interface Section { sectionCode: string; sectionName: string; maxLimit: number | null; description: string | null; isActive: boolean }
export interface Regime {
  id: string; financialYearId: string; regime: "old" | "new"; basicExemptionLimit: number; standardDeduction: number; rebate87aLimit: number;
  rebate87aAmount: number; cessRate: number; isDefault: boolean; isActive: boolean; notes: string | null; updatedAt: string;
  slabs: Slab[]; surchargeRules: Surcharge[]; deductionSections: Section[];
}
export interface FinancialYear { id: string; code: string; label: string; startDate: string; endDate: string; isActive: boolean }
export interface YearConfig { financialYear: { id: string; code: string; label: string; isActive: boolean } | null; regimes: Regime[] }
export interface Declaration extends Record<Declared, number> {
  id: string; financialYear: string; regime: "old" | "new"; status: DeclarationStatus; remarks: string | null;
  user: { id: string; name: string; employeeCode: string | null; department: string | null };
  otherDeductions: Record<string, number>; totalDeclared: number; submittedAt: string | null; verifiedBy: string | null; verifiedAt: string | null; createdAt: string;
}
export interface Proof {
  id: string; section: string; description: string | null; amount: number; status: "pending" | "approved" | "rejected"; remarks: string | null;
  document: { id: string; title: string; fileName: string } | null; reviewer: string | null; reviewedAt: string | null; createdAt: string;
}
export interface ChangeLogEntry { id: string; entityType: string; entityId: string; action: string; changedFields: unknown; changedBy: string | null; changedAt: string }

type Paged<T> = { items: T[]; total: number; page: number; pageSize: number };
const send = (method: "POST" | "PATCH" | "PUT" | "DELETE", body?: object) => ({ method, body });

export const tax = {
  years: () => api<{ items: FinancialYear[] }>("/hr-tax/financial-years"),
  addYear: (code: string) => api<{ financialYear: FinancialYear }>("/hr-tax/financial-years", send("POST", { code })),
  activateYear: (id: string) => api("/hr-tax/financial-years/" + id + "/activate", send("POST", {})),
  regimesOf: (yearId: string) => api<YearConfig>(`/hr-tax/financial-years/${yearId}/regimes`),
  saveRegime: (id: string, body: object) => api<{ regime: Regime }>(`/hr-tax/regimes/${id}`, send("PATCH", body)),
  createRegime: (body: object) => api<{ regime: Regime }>("/hr-tax/regimes", send("POST", body)),
  changelog: () => api<{ items: ChangeLogEntry[] }>("/hr-tax/changelog"),
  approval: () => api<{ approver: { id: string; name: string; active: boolean } | null; canApprove: boolean }>("/hr-tax/approval"),
  saveApproval: (approverId: string | null) => api("/hr-tax/approval", send("PUT", { approverId })),
  declarations: (query: { financialYear?: string; status?: string; q?: string; page: number; pageSize: number }) => api<Paged<Declaration>>("/hr-tax/declarations", { query }),
  verify: (id: string, status: "verified" | "rejected", remarks?: string) => api(`/hr-tax/declarations/${id}/verify`, send("POST", { status, ...(remarks ? { remarks } : {}) })),
  proofsOf: (id: string) => api<{ items: Proof[] }>(`/hr-tax/declarations/${id}/proofs`),
  reviewProof: (id: string, status: "approved" | "rejected", remarks?: string) => api(`/hr-tax/proofs/${id}/review`, send("POST", { status, ...(remarks ? { remarks } : {}) })),
};

export const myTax = {
  config: () => api<YearConfig & { financialYears: Array<{ code: string; label: string; isActive: boolean }> }>("/hr-my-tax/config"),
  list: () => api<Paged<Declaration>>("/hr-my-tax/declarations", { query: { pageSize: 100 } }),
  create: (body: object) => api<{ declaration: Declaration }>("/hr-my-tax/declarations", send("POST", body)),
  update: (id: string, body: object) => api<{ declaration: Declaration }>(`/hr-my-tax/declarations/${id}`, send("PATCH", body)),
  remove: (id: string) => api(`/hr-my-tax/declarations/${id}`, send("DELETE")),
  submit: (id: string) => api(`/hr-my-tax/declarations/${id}/submit`, send("POST", {})),
  proofsOf: (id: string) => api<{ items: Proof[] }>(`/hr-my-tax/declarations/${id}/proofs`),
  addProof: (body: object) => api<{ id: string }>("/hr-my-tax/proofs", send("POST", body)),
};

export const rupee = (n: number) => (n || 0).toLocaleString("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 });

/** The amounts a declaration lists, as label and value, leaving out zeroes. */
export function declaredLines(d: Pick<Declaration, Declared | "otherDeductions">) {
  return [
    ...DECLARED.filter((k) => d[k] > 0).map((k) => [DECLARED_LABEL[k], d[k]] as const),
    ...Object.entries(d.otherDeductions ?? {}).filter(([, v]) => v > 0).map(([k, v]) => [k, v] as const),
  ];
}

/**
 * The form's sections for a regime, as HRMS builds them: known sections fill
 * their column, others go in "other deductions" under their code.
 */
export function formSections(regime: Regime | undefined) {
  return (regime?.deductionSections ?? []).filter((s) => s.isActive).map((s) => ({
    code: s.sectionCode, label: s.sectionName, hint: s.description ?? "", max: s.maxLimit, column: SECTION_COLUMN[s.sectionCode] ?? null,
  }));
}
