/**
 * Client for salary components, salaries and payroll (`apps/api/src/routes/hr-salary.ts`
 * and `hr-payroll.ts`). Amounts are rupees a month unless a name says otherwise.
 */
import { api, apiBlob } from "./apiClient";
import type { StatutoryRules } from "./salaryStructure";

export type ComponentType = "earning" | "deduction" | "employer_contribution";
export interface SalaryComponent {
  id: string; name: string; code: string; type: ComponentType; calculationType: "fixed" | "percentage"; percentageOf: string | null;
  /** Rupees a month, or the percentage. */
  defaultValue: number; isTaxable: boolean; isMandatory: boolean; displayOrder: number; isActive: boolean;
  /** For PF under the Code: HR's mark, or null to decide by the code. */
  codeWages: boolean | null;
  /** What PF under the Code does with it (always false for deductions and employer contributions). */
  countsAsWages: boolean;
  /** Paid from approved travel claims and expenses, never part of a salary. */
  variable: boolean;
}
export interface SalaryTotals {
  totalEarnings: number; totalDeductions: number; employerContributions: number; netSalary: number; grossSalary: number; monthlyCtc: number; annualCtc: number;
}
export interface SalaryLine {
  id: string; componentId: string; code: string; name: string; type: ComponentType; calculationType: string; percentageOf: string | null; amount: number; effectiveFrom: string;
}
export interface EmployeeSalary extends SalaryTotals {
  employee: { id: string; name: string; employeeCode: string };
  components: SalaryLine[];
  /** The active components, for the form. */
  catalogue: SalaryComponent[];
  rules: StatutoryRules;
}
export interface CompensationRow extends SalaryTotals {
  user: { id: string; name: string; employeeCode: string }; department: string | null; designation: string | null; joiningDate: string; componentCount: number;
}

export type PayrollStatus = "generated" | "reviewed" | "processed" | "paid" | "cancelled";
export const STATUS_LABEL: Record<PayrollStatus, string> = { generated: "Generated", reviewed: "Reviewed", processed: "Approved", paid: "Paid", cancelled: "Cancelled" };
export const STATUS_TONE: Record<PayrollStatus, "warning" | "info" | "brand" | "success" | "neutral"> = {
  generated: "warning", reviewed: "info", processed: "brand", paid: "success", cancelled: "neutral",
};

type By = { name: string | null; at: string } | null;
export interface PayrollRow {
  id: string; month: number; year: number; status: PayrollStatus;
  user: { id: string; name: string; employeeCode: string | null; department: string | null; designation: string | null };
  basicSalary: number; hra: number; grossSalary: number; pf: number; esi: number; tds: number; professionalTax: number; employerPf: number; employerEsi: number;
  ctcGross: number; totalDeductions: number; otAmount: number; netSalary: number; daysWorked: number; lossOfPayDays: number; compOffDays: number;
  allowances: Record<string, number>; otherDeductions: Record<string, number>;
  totalWorkingDays: number; periodStart: string; periodEnd: string; paymentDate: string; notes: string | null;
  generated: By; reviewed: By; approved: By; paidAt: string | null; nextStatuses: PayrollStatus[];
}
export interface PayslipLine { label: string; amount: number }
export interface Payslip {
  id: string; status?: PayrollStatus;
  employee: { name: string; employeeCode: string | null; designation: string | null; department: string | null; joiningDate: string | null; pfNumber: string | null; esiNumber: string | null };
  monthName: string; year: number; periodStart: string; periodEnd: string; paymentDate: string;
  earnings: PayslipLine[]; totalEarnings: number; deductions: PayslipLine[]; totalDeductions: number; netSalary: number; netInWords: string;
  employer: { pf: number; esi: number }; fullMonthGross: number; days: { total: number; paid: number; unpaid: number; compOff: number };
}
export interface PayDayNote { date: string; reason: string; message: string }
export interface PayrollCheck {
  month: number; year: number; from: string; to: string; today: string; checked: number; blocked: number; next: string | null;
  items: Array<{ user: { id: string; name: string; employeeCode: string }; fieldStaff: boolean; blocking: PayDayNote[]; advisory: PayDayNote[] }>;
}
export interface MonthTotals {
  counts: Record<PayrollStatus, number>;
  totals: { grossSalary: number; otAmount: number; totalDeductions: number; netSalary: number; employerPf: number; employerEsi: number };
  /** People topped up to the minimum wage this month and at least the two before; `total` adds up the run. */
  repeatedTopUps: Array<{ userId: string; name: string; employeeCode: string; months: number; total: number }>;
}
export interface GenerateAllResult {
  generated: number; next: string | null;
  errors: Array<{ userId: string; name: string; employeeCode: string; code: string; message: string; days?: PayDayNote[] }>;
}
export type PaymentDayRule = "last_working_day" | "fixed" | "offset";
export interface PayrollSettings extends StatutoryRules {
  cycle: { enabled: boolean; cutoffDay: number; paymentDayRule: PaymentDayRule; paymentFixedDay: number; paymentOffsetDays: number };
  canApprove: boolean; approver: { id: string; name: string; active: boolean } | null;
  /** Attach the payslip PDF, locked, to the employee's "paid" email. */
  emailPayslipPdf: boolean;
  /** Income tax on one-off pay (incentives, claims, top-ups): all in the month paid, or spread over the rest of the financial year. */
  oneOffTax?: "at_once" | "spread";
  /** With the PDF emailed: active people with no date of birth, who get no PDF. */
  withoutBirthDate: Array<{ id: string; name: string; employeeCode: string }>;
  /** False until the company has an active financial year with tax slabs; TDS then uses the built-in 2025-26 new regime. */
  taxSetUp: boolean;
}
/** Each person's PF for a full month on basic and under the Code. */
export interface PfPreview {
  current: "basic" | "code"; ceiling: number;
  rows: Array<{ userId: string; name: string; employeeCode: string | null; basic: { pf: number; employerPf: number }; code: { pf: number; employerPf: number }; change: number }>;
  problems: Array<{ userId: string; name: string; employeeCode: string | null; message: string }>;
  totals: { basic: { pf: number; employerPf: number }; code: { pf: number; employerPf: number } };
}
export interface MyPayslipRow { id: string; month: number; year: number; netSalary: number; paymentDate: string; daysWorked: number; totalWorkingDays: number }
export type BankInclude = "approved" | "paid" | "all";

type Paged<T> = { items: T[]; total: number; page: number; pageSize: number };
const send = (method: "POST" | "PATCH" | "PUT" | "DELETE", body?: object) => ({ method, body });

export const salary = {
  components: (activeOnly = false) => api<{ items: SalaryComponent[] }>("/hr-ctc-components", { query: activeOnly ? { active: "true" } : undefined }),
  saveComponent: (id: string | null, body: object) =>
    api<{ component: SalaryComponent }>(id ? `/hr-ctc-components/${id}` : "/hr-ctc-components", send(id ? "PATCH" : "POST", body)),
  deleteComponent: (id: string) => api(`/hr-ctc-components/${id}`, send("DELETE")),
  addStandard: () => api<{ added: string[] }>("/hr-ctc-components/standard", send("POST", {})),
  overview: () => api<{ items: CompensationRow[] }>("/hr-compensation"),
  of: (userId: string) => api<EmployeeSalary>(`/hr-compensation/${userId}`),
  save: (userId: string, components: Array<{ componentId: string; amount: number }>) => api<EmployeeSalary>(`/hr-compensation/${userId}`, send("POST", { components })),
};

export const payroll = {
  settings: () => api<PayrollSettings>("/hr-payroll/settings"),
  saveSettings: (body: object) => api<PayrollSettings>("/hr-payroll/settings", send("PUT", body)),
  pfPreview: () => api<PfPreview>("/hr-payroll/settings/pf-preview"),
  list: (query: { month: number; year: number; status?: string; q?: string; page: number; pageSize: number }) => api<Paged<PayrollRow>>("/hr-payroll", { query }),
  summary: (month: number, year: number) => api<MonthTotals>("/hr-payroll/summary", { query: { month, year } }),
  check: (month: number, year: number, after?: string) => api<PayrollCheck>("/hr-payroll/check", { query: { month, year, after } }),
  generate: (body: { userId: string; month: number; year: number }) => api<{ payslip: PayrollRow }>("/hr-payroll/generate", send("POST", body)),
  generateAll: (body: { month: number; year: number; after?: string }) => api<GenerateAllResult>("/hr-payroll/generate-all", send("POST", body)),
  setStatus: (id: string, status: PayrollStatus) => api<{ payslip: PayrollRow }>(`/hr-payroll/${id}/status`, send("PATCH", { status })),
  setStatuses: (body: { status: PayrollStatus; ids: string[] } | { status: PayrollStatus; fromStatus: PayrollStatus; month: number; year: number }) =>
    api<{ updated: number; remaining: number; skippedOwn: number }>("/hr-payroll/status", send("PATCH", body)),
  payslip: (id: string) => api<Payslip>(`/hr-payroll/${id}/payslip`),
  payslipPdf: (id: string) => apiBlob(`/hr-payroll/${id}/payslip.pdf`),
  bankCheck: (month: number, year: number, include: BankInclude) =>
    api<{ people: number; total: number; missing: Array<{ id: string; name: string; employeeCode: string | null }> }>("/hr-payroll/bank-sheet/check", { query: { month, year, include } }),
  bankSheet: (body: { month: number; year: number; include: BankInclude; format: "excel" | "pdf"; userIds?: string[] }) =>
    apiBlob("/hr-payroll/bank-sheet", { method: "POST", body }),
};

export const myPayslips = {
  list: (year?: number) => api<{ items: MyPayslipRow[]; years: number[] }>("/hr-my-payslips", { query: year ? { year } : undefined }),
  get: (id: string) => api<Payslip>(`/hr-my-payslips/${id}`),
  pdf: (id: string) => apiBlob(`/hr-my-payslips/${id}/pdf`),
};

export const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** Rupees with paise, as on the payslip. */
export const money = (n: number) => (n || 0).toLocaleString("en-IN", { style: "currency", currency: "INR", minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** Whole rupees, for yearly figures that are whole rupees already. */
export const rupees = (n: number) => (n || 0).toLocaleString("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 });

export function saveFile(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Codes payroll works out itself. A deduction with one of these codes is not taken again. */
export const BUILT_IN_DEDUCTIONS = ["PF", "ESI", "PTAX", "TDS"] as const;

/**
 * A deduction whose code looks like PF, ESI, professional tax or TDS but is not
 * one of the four codes is taken as well as the one payroll works out, so it
 * would be taken twice.
 */
export function looksBuiltIn(code: string, type: ComponentType): string | null {
  const c = code.trim().toUpperCase();
  if (type !== "deduction" || !c || (BUILT_IN_DEDUCTIONS as readonly string[]).includes(c)) return null;
  const words = c.split(/[^A-Z0-9]+/);
  const has = (...list: string[]) => words.some((w) => list.includes(w));
  if (has("PF", "EPF", "VPF", "PROVIDENT")) return "PF";
  if (has("ESI", "ESIC")) return "ESI";
  if (has("PTAX", "PT", "PROF", "PROFTAX", "PROFESSIONAL")) return "PTAX";
  if (has("TDS", "IT", "ITAX", "INCOMETAX", "INCOME")) return "TDS";
  return null;
}

/** The month before today: payroll is usually run for the month that has just ended. */
export function lastMonth(today = new Date()) {
  const d = new Date(today.getFullYear(), today.getMonth() - 1, 1);
  return { month: d.getMonth() + 1, year: d.getFullYear() };
}

/* ------------------------------------------- travel and expenses in payroll */

export interface Treatment { incomeTax: boolean; pf: boolean; esi: boolean; professionalTax: boolean }
export interface PayMapping {
  source: string; label: string; componentId: string | null; outsidePayroll: boolean; treatment: Treatment;
  notes: string | null; confirmed: boolean; confirmedAt: string | null;
}
export interface TravelRate { id: string; ratePerKm: number; dailyAllowance: number; effectiveFrom: string; effectiveTo: string | null }
export interface ExpensePay {
  payoutMode: "separate" | "payslip"; inclusionOffsetDays: number; version: number; externalHrms: boolean; active: boolean;
  grades: Array<{ id: string; name: string; level: number; isActive: boolean; employees: number; rates: TravelRate[] }>;
  components: Array<{ id: string; code: string; name: string; variable: boolean; isActive: boolean; isTaxable: boolean }>;
  mappings: PayMapping[];
  held: Array<{ reason: string; message: string; count: number; amount: number }>;
  toPaySeparately: { count: number; amount: number };
}
export interface PayoutLine {
  id: string; userId: string; name: string; employeeCode: string; sourceType: "expense" | "travel_claim"; sourceId: string; revision: number;
  mapping: string; label: string; componentName: string; amount: number; sourceDate: string; state: string;
  heldReason: string | null; heldMessage: string | null; paidAt: string | null; paidRef: string | null; targetMonth: number | null; targetYear: number | null;
}
/** How an approved expense or travel claim was paid, on the built-in payroll. */
export interface PaymentStatus { state: "held" | "waiting" | "in_payroll" | "paid"; label: string; amount: number; month: number | null; year: number | null; paidAt: string | null }
export const NO_TREATMENT: Treatment = { incomeTax: false, pf: false, esi: false, professionalTax: false };
export const TREATMENT_LABELS: Array<[keyof Treatment, string]> = [["incomeTax", "Income tax"], ["pf", "PF"], ["esi", "ESI"], ["professionalTax", "Professional tax"]];

export const expensePay = {
  get: () => api<ExpensePay>("/hr-payroll/expense-pay"),
  saveSettings: (body: { payoutMode?: "separate" | "payslip"; inclusionOffsetDays?: number }) => api<ExpensePay>("/hr-payroll/expense-pay/settings", send("PUT", body)),
  addRate: (body: { gradeId: string; ratePerKm: number; dailyAllowance: number; effectiveFrom: string }) => api<ExpensePay>("/hr-payroll/expense-pay/rates", send("POST", body)),
  saveMapping: (body: Omit<PayMapping, "label" | "confirmedAt">) => api<ExpensePay>("/hr-payroll/expense-pay/mappings", send("PUT", body)),
  defaults: () => api<ExpensePay>("/hr-payroll/expense-pay/defaults", send("POST", {})),
  release: () => api<{ released: number }>("/hr-payroll/expense-pay/release", send("POST", {})),
  payouts: (state: "waiting" | "paid" | "held") => api<{ items: PayoutLine[]; total: number }>("/hr-payroll/expense-pay/payouts", { query: { state } }),
  markPaid: (body: { lineIds: string[]; paidOn: string; reference: string }) => api<{ paid: number }>("/hr-payroll/expense-pay/payouts/paid", send("POST", body)),
  payoutSheet: () => apiBlob("/hr-payroll/expense-pay/payout-sheet"),
};

/** TDS on an agent's commission: company settings (CA confirms). */
export interface AgentTdsSettings { rateWithPan: number; rateWithoutPan: number; yearThreshold: number; section: string }
export interface AgentPayout {
  id: string; userId: string; name: string; employeeCode: string; bankOnFile: boolean; scheme: string; periodKey: string;
  creditedOn: string; gross: number; tdsRate: number; tds: number; net: number; panOnFile: boolean; section: string;
  state: "waiting" | "paid"; paidOn: string | null; paidRef: string | null;
}
export interface AgentPayoutList { items: AgentPayout[]; totals: { gross: number; tds: number; net: number }; settings: AgentTdsSettings }

/** Commission agents: approved incentives after TDS, paid outside payroll. */
export const agentPay = {
  list: (state: "waiting" | "paid") => api<AgentPayoutList>("/hr-payroll/agent-payouts", { query: { state } }),
  saveSettings: (body: { settings: AgentTdsSettings; reason: string }) => api<AgentTdsSettings>("/hr-payroll/agent-payouts/settings", send("PUT", body)),
  markPaid: (body: { ids: string[]; paidOn: string; reference: string }) => api<{ paid: number }>("/hr-payroll/agent-payouts/paid", send("POST", body)),
  sheet: () => apiBlob("/hr-payroll/agent-payouts/sheet"),
  tdsReport: (year: number, quarter: number) => apiBlob(`/hr-payroll/agent-payouts/tds-report?year=${year}&quarter=${quarter}`),
};

/** The financial year (start year) and quarter of a YYYY-MM-DD day: Q1 is April to June. */
export function financialQuarter(day: string) {
  const [y, m] = day.split("-").map(Number) as [number, number];
  return { year: m >= 4 ? y : y - 1, quarter: m >= 4 ? Math.floor((m - 4) / 3) + 1 : 4 };
}
