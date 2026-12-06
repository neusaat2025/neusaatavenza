/** Client for the monthly statutory registers (`apps/api/src/routes/hr-statutory.ts`). */
import { api, apiBlob } from "./apiClient";

export type RegisterKind = "pf" | "esi" | "pt" | "tds";
export type RegisterInclude = "all" | "approved" | "paid";
export const REGISTER_KINDS: Array<{ id: RegisterKind; label: string }> = [
  { id: "pf", label: "PF" }, { id: "esi", label: "ESI" }, { id: "pt", label: "Professional tax" }, { id: "tds", label: "TDS" },
];

export interface RegisterColumn { key: string; header: string; type?: "money" | "days" | "text" }
export interface RegisterRow {
  userId: string; name: string; employeeCode: string | null; number: string | null; payslip: "approved" | "paid";
  [key: string]: string | number | null;
}
export interface Register {
  kind: RegisterKind; title: string; month: number; year: number; period: string; include: RegisterInclude;
  numberHeader: string | null; columns: RegisterColumn[]; rows: RegisterRow[]; totals: Record<string, number>;
  missingNumber: Array<{ userId: string; name: string; employeeCode: string | null }>;
}

export const statutory = {
  register: (q: { kind: RegisterKind; month: number; year: number; include: RegisterInclude }) => api<Register>("/hr-statutory/registers", { query: q }),
  download: (body: { kind: RegisterKind; month: number; year: number; include: RegisterInclude; format: "excel" | "csv" }) =>
    apiBlob("/hr-statutory/registers/download", { method: "POST", body }),
};

/** A register cell as text: rupees with paise, days as they are, text or a dash. */
export function cellText(value: string | number | null | undefined, type?: RegisterColumn["type"]): string {
  if (value === null || value === undefined || value === "") return "—";
  if (type === "money") return Number(value).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return String(value);
}

/** The file name the server gives, for saving the download. */
export const registerFile = (r: Pick<Register, "title" | "period">, format: "excel" | "csv") =>
  `${r.title.replace(/ /g, "_")}_${r.period.replace(" ", "_")}.${format === "csv" ? "csv" : "xlsx"}`;
