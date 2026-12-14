import { createHash } from "node:crypto";
import { z } from "zod";
import { resolvePayrollPeriod, type PayrollCycle, type VariablePayments } from "./payroll-calculation.js";

/**
 * Rules for paying approved travel claims and expenses through payroll, as in
 * HRMS's Avenza payments (`neusaathrms/backend/src/modules/avenza/payments.ts`
 * and `claim-period-policy.ts`). Nothing here reads or writes the database.
 */

/** Which deductions and taxes a payment counts for. All off: a reimbursement. */
export const treatmentSchema = z.object({ incomeTax: z.boolean(), pf: z.boolean(), esi: z.boolean(), professionalTax: z.boolean() }).strict();
export type Treatment = z.infer<typeof treatmentSchema>;
export const NO_TREATMENT: Treatment = { incomeTax: false, pf: false, esi: false, professionalTax: false };

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

export interface GradeRate { gradeId: string; ratePerKm: number; dailyAllowance: number; effectiveFrom: string; effectiveTo: string | null }

/** The rate in force for a grade on a date (yyyy-mm-dd), or null. */
export function rateOn<R extends GradeRate>(rates: R[], gradeId: string | null | undefined, date: string): R | null {
  if (!gradeId) return null;
  return rates
    .filter((r) => r.gradeId === gradeId && r.effectiveFrom <= date && (r.effectiveTo === null || r.effectiveTo >= date))
    .sort((a, b) => b.effectiveFrom.localeCompare(a.effectiveFrom))[0] ?? null;
}

/** The pay month a date belongs to. After a custom cycle's cut-off, it is next month's. */
export function periodOf(date: string, cycle: PayrollCycle | null): { month: number; year: number } {
  const [year, month, day] = date.split("-").map(Number) as [number, number, number];
  const cutoff = Math.min(28, Math.max(1, Number(cycle?.cutoffDay) || 25));
  const next = !!cycle?.enabled && day > cutoff;
  return { month: next ? (month === 12 ? 1 : month + 1) : month, year: next && month === 12 ? year + 1 : year };
}

const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const OPEN = new Set(["generated", "cancelled"]);

/**
 * The first pay month, from today's, that is still open for this person and
 * whose period has not closed (its end plus the inclusion days, inclusive).
 * Reviewed, approved and paid months are skipped. Null if none in two years.
 */
export function choosePayMonth(input: {
  today: string; approvedOn: string; cycle: PayrollCycle | null; offsetDays: number;
  payrolls: { month: number; year: number; status: string }[];
}): { month: number; year: number } | null {
  const first = periodOf(input.today, input.cycle);
  // The previous month too: it can still be open by its inclusion days.
  const start = first.year * 12 + first.month - 1 - 1;
  for (let i = 0; i < 26; i++) {
    const year = Math.floor((start + i) / 12), month = ((start + i) % 12) + 1;
    const { periodEndIso: end } = resolvePayrollPeriod(month, year, [1, 2, 3, 4, 5], input.cycle);
    const status = input.payrolls.find((p) => p.month === month && p.year === year)?.status;
    if (end < input.approvedOn) continue;
    if (input.today > addDays(end, input.offsetDays)) continue;
    if (status && !OPEN.has(status)) continue;
    return { month, year };
  }
  return null;
}

export interface MappingState {
  componentId: string | null; componentActive: boolean; componentVariable: boolean;
  outsidePayroll: boolean; confirmed: boolean; treatment: unknown;
}
export type HoldReason = "mapping_required" | "treatment_not_confirmed" | "component_inactive" | "component_not_variable";

/** Why a payment cannot be paid yet. Unmapped or unconfirmed payments are held, never paid (HRMS). */
export function holdReason(m: MappingState | null): HoldReason | null {
  // No component and not paid outside payroll: choosing one comes first.
  if (!m || (!m.componentId && !m.outsidePayroll)) return "mapping_required";
  if (!m.confirmed || !treatmentSchema.safeParse(m.treatment).success) return "treatment_not_confirmed";
  if (m.outsidePayroll) return null;
  if (!m.componentActive) return "component_inactive";
  if (!m.componentVariable) return "component_not_variable";
  return null;
}

/** One-off payments for the payslip: lines by component and totals for each treatment. */
export function variableFromLines(lines: { componentName: string; amount: number; treatment: Treatment; mapping?: string }[], taxableYearToDate: number): VariablePayments {
  const v: VariablePayments = { total: 0, incomeTax: 0, taxableYearToDate: round2(taxableYearToDate), pf: 0, esi: 0, professionalTax: 0, lines: {}, remuneration: 0, incentive: 0 };
  for (const l of lines) {
    const n = Number(l.amount);
    v.total += n;
    // Incentive and commission are pay, unlike reimbursements (see VariablePayments.remuneration).
    if (l.mapping?.startsWith("incentive:")) {
      v.incentive! += n;
      if (!l.treatment.pf) v.remuneration! += n;
    }
    v.lines[l.componentName] = round2((v.lines[l.componentName] ?? 0) + n);
    for (const key of ["incomeTax", "pf", "esi", "professionalTax"] as const) if (l.treatment[key]) v[key] += n;
  }
  for (const key of ["total", "incomeTax", "pf", "esi", "professionalTax"] as const) v[key] = round2(v[key]);
  v.remuneration = round2(v.remuneration!);
  v.incentive = round2(v.incentive!);
  return v;
}

/** Identifies the lines a payslip was worked out with. */
export function lineFingerprint(lines: { id: string; revision: number; amount: number | string }[]): string {
  const key = lines.map((l) => `${l.id}:${l.revision}:${Number(l.amount).toFixed(2)}`).sort().join("|");
  return createHash("sha256").update(key).digest("hex").slice(0, 32);
}

/**
 * A corrected claim or expense. Lines not yet in a locked payslip (reviewed,
 * approved or paid) are voided and replaced. What a locked payslip holds stays,
 * and only the difference is paid, in a later open month (HRMS).
 */
export function correctionPlan(previous: { id: string; mapping: string; amount: number; locked: boolean }[], next: Record<string, number>) {
  const voidIds = previous.filter((l) => !l.locked).map((l) => l.id);
  const kept: Record<string, number> = {};
  for (const l of previous) if (l.locked) kept[l.mapping] = round2((kept[l.mapping] ?? 0) + l.amount);
  const amounts: Record<string, number> = {};
  for (const mapping of new Set([...Object.keys(kept), ...Object.keys(next)])) {
    const diff = round2((next[mapping] ?? 0) - (kept[mapping] ?? 0));
    if (diff !== 0) amounts[mapping] = diff;
  }
  return { voidIds, amounts };
}
