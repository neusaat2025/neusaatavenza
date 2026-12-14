/** Client for incentives (`apps/api/src/routes/incentives.ts`). Amounts are rupees. */
import { api, apiBlob } from "./apiClient";

export type Slab = { fromPct: number; amount?: number; percentOfSales?: number };
export type Component =
  | { kind: "achievement_slab"; label?: string; slabs: Slab[] }
  | { kind: "sales_commission"; label?: string; percent: number; minAchievementPct?: number }
  | { kind: "product_units"; label?: string; productId: string; perUnit: number; minUnits?: number };
export interface Rules {
  components: Component[];
  qualifier?: { minAchievementPct?: number; minCompletedVisits?: number };
  cap?: number;
  eligibleRepIds: string[];
}
export type SchemeStatus = "draft" | "active" | "archived";
export interface Scheme {
  id: string; name: string; description: string | null; periodType: string; periodKey: string; periodStart: string; periodEnd: string;
  status: SchemeStatus; rules: Rules; locked: boolean; payouts?: number;
}
export type PayoutStatus = "computed" | "approved" | "rejected" | "paid";
export interface Measures { target: number; sales: number; orders: number; completedVisits: number; achievementPct: number | null; capped?: boolean }
export interface PayoutPart { kind: Component["kind"]; label: string; basis: string; payout: number }
export interface Payout {
  id: string; schemeId: string; rep: { id: string; name: string }; measures: Measures; components: PayoutPart[]; qualified: boolean; reason: string | null;
  gross: number; adjustment: number; adjustmentNote: string | null; net: number; status: PayoutStatus;
  decisionNote: string | null; paidAt: string | null; paidReference: string | null;
  /** Where the approved amount is in payroll, for companies that pay incentives through it. */
  payment?: PayoutPayment | null;
}
export interface PayoutPayment { state: "held" | "waiting" | "in_payroll" | "paid"; label: string; amount: number; agent?: boolean }
/** Paid in a payslip, or a commission agent's paid after TDS from Agent payouts: not marked paid here. */
export const paidThroughPayroll = (p: Pick<Payout, "payment">) => p.payment?.state === "in_payroll" || !!p.payment?.agent;
export interface Period { key: string; label: string; start: string; end: string }

const post = (body: object = {}) => ({ method: "POST" as const, body });

export const incentives = {
  schemes: () => api<{ items: Scheme[]; manage: boolean }>("/incentives/schemes"),
  save: (id: string | null, body: object) => api<{ scheme: Scheme }>(id ? `/incentives/schemes/${id}` : "/incentives/schemes", { method: id ? "PATCH" : "POST", body }),
  status: (id: string, status: SchemeStatus) => api<{ scheme: Scheme }>(`/incentives/schemes/${id}/status`, post({ status })),
  remove: (id: string) => api(`/incentives/schemes/${id}`, { method: "DELETE" }),
  compute: (id: string) => api<{ computed: number; keptDecided: number; finished: boolean }>(`/incentives/schemes/${id}/compute`, post()),
  payouts: (id: string) => api<{ items: Payout[]; totals: { gross: number; net: number; reps: number } }>(`/incentives/schemes/${id}/payouts`),
  adjust: (id: string, amount: number, note: string) => api<{ payout: Payout }>(`/incentives/payouts/${id}/adjust`, post({ amount, note })),
  decide: (ids: string[], decision: "approved" | "rejected", note?: string) => api<{ decided: number }>("/incentives/payouts/decision", post({ ids, decision, note })),
  paid: (ids: string[], reference: string) => api<{ paid: number }>("/incentives/payouts/paid", post({ ids, reference })),
  mine: () => api<{
    estimates: Array<{ scheme: Scheme; measures: Omit<Measures, "achievementPct">; result: { achievementPct: number | null; qualified: boolean; reason: string | null; components: PayoutPart[]; gross: number; capped: boolean } }>;
    payouts: Array<Payout & { scheme: { name: string; periodKey: string } }>;
  }>("/incentives/mine"),
  periods: (periodType?: string) => api<{ periodType: string; periods: Period[] }>("/sales-targets/periods", { query: { periodType } }),
  download: async (id: string, periodKey: string) => {
    const blob = await apiBlob(`/incentives/schemes/${id}/payouts/download`);
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = `incentives-${periodKey}.xlsx`; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  },
};

export const rupees = (n: number) => `₹${n.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
export const STATUS_LABEL: Record<PayoutStatus, string> = { computed: "Waiting", approved: "Approved", rejected: "Not approved", paid: "Paid" };
export const STATUS_TONE: Record<PayoutStatus, "warning" | "success" | "danger" | "info"> = { computed: "warning", approved: "success", rejected: "danger", paid: "info" };
export const SCHEME_LABEL: Record<SchemeStatus, string> = { draft: "Draft", active: "Active", archived: "Archived" };
export const KIND_LABEL: Record<Component["kind"], string> = { achievement_slab: "Target achievement slabs", sales_commission: "Commission on sales", product_units: "Per unit of a product" };
