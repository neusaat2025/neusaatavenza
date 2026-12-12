/**
 * How a salary is filled in from its components, moved from the HRMS "Define
 * Annual CTC Structure" form, and the totals from `ctc.repository.ts`.
 *
 * MOVED, NOT REWRITTEN, like payroll-calculation.ts and tested the same way.
 * The form works in whole rupees a year, and a month's amount is saved.
 */
import type { StatutoryRules } from "./payroll-calculation.js";

export interface StructureComponent {
  id: string;
  code: string;
  type: string;
  calculation_type: string;
  percentage_of: string | null;
  default_value: string | number | null;
  /** Counts as wages for PF under the Code. Null or missing: decided by its code. */
  code_wages?: boolean | null;
}
/** Yearly amounts by component id. */
export type AnnualAmounts = Record<string, number>;

/**
 * Earnings the Code on Social Security, s.2(88), leaves out of wages: house rent,
 * conveyance and travel, bonus, overtime and commission. Anything else counts,
 * Basic always. HR can mark a component either way.
 */
const CODE_EXCLUDED = new Set(["HRA", "CONVEYANCE", "TRANSPORT", "BONUS", "OT", "OVERTIME", "COMMISSION"]);
export const codeWagesByDefault = (code: string | null) => !CODE_EXCLUDED.has((code || "").toUpperCase());
export const countsAsCodeWages = (code: string | null, marked: boolean | null | undefined) =>
  (code || "").toUpperCase() === "BASIC" || (marked ?? codeWagesByDefault(code));

/** Wages under the Code: the wage parts, plus what the excluded parts have over half of the total. */
export function codeWages(wages: number, total: number) {
  const excluded = total - wages;
  return Math.round((excluded > total / 2 ? wages + (excluded - total / 2) : wages) * 100) / 100;
}

/** What PF is worked out on for a year: basic, or wages under the Code when the company chose them. */
function pfWagesAnnual(components: StructureComponent[], amounts: AnnualAmounts, basicAnnual: number, rules: StatutoryRules): number {
  if (rules.pf.wageBasis !== "code") return basicAnnual;
  const earnings = components.filter((c) => c.type === "earning");
  const total = earnings.reduce((sum, c) => sum + (amounts[c.id] || 0), 0);
  const wages = earnings.filter((c) => countsAsCodeWages(c.code, c.code_wages)).reduce((sum, c) => sum + (amounts[c.id] || 0), 0);
  return codeWages(wages, total);
}

/** A percentage component for a year. PF and ESI follow the statutory rules instead of their own percentage. */
export function computePercentageAmount(
  comp: StructureComponent, basicAnnual: number, grossAnnual: number, rules: StatutoryRules, pfWages: number = basicAnnual,
): number {
  const code = (comp.code || "").toUpperCase();
  if (code === "PF" || code === "EMP_PF") {
    if (!rules.pf.enabled) return 0;
    const monthlyBasic = pfWages / 12;
    const cappedMonthlyBasic = Math.min(monthlyBasic, Number(rules.pf.ceilingBasic) || 0);
    const rate = code === "PF" ? rules.pf.employeeRate : rules.pf.employerRate;
    return Math.round(cappedMonthlyBasic * (Number(rate) / 100) * 12);
  }
  if (code === "ESI" || code === "EMP_ESI") {
    if (!rules.esi.enabled) return 0;
    const monthlyGross = grossAnnual / 12;
    if (monthlyGross > (Number(rules.esi.grossThreshold) || 0)) return 0;
    const rate = code === "ESI" ? rules.esi.employeeRate : rules.esi.employerRate;
    return Math.round(grossAnnual * (Number(rate) / 100));
  }
  const pct = Number(comp.default_value) || 0;
  if (comp.percentage_of === "BASIC") return Math.round(basicAnnual * (pct / 100));
  if (comp.percentage_of === "GROSS") return Math.round(grossAnnual * (pct / 100));
  return 0;
}

const grossOf = (components: StructureComponent[], amounts: AnnualAmounts) =>
  components.filter((c) => c.type === "earning").reduce((sum, c) => sum + (amounts[c.id] || 0), 0);

/** The amounts when the form opens: what is saved, or else each component's default. */
export function buildInitialAmounts(
  components: StructureComponent[], existing: Array<{ component_id: string; amount: string | number }>, basicSalary: number, rules: StatutoryRules,
): AnnualAmounts {
  const basicComp = components.find((c) => c.code === "BASIC");
  const amounts: AnnualAmounts = {};
  // 1. Saved and fixed amounts
  for (const comp of components) {
    const saved = existing.find((c) => c.component_id === comp.id);
    if (saved) amounts[comp.id] = Math.round(Number(saved.amount) * 12);
    else if (comp.calculation_type !== "percentage") amounts[comp.id] = Math.round((Number(comp.default_value) || 0) * 12);
  }
  const basicAnnual = basicComp ? (amounts[basicComp.id] ?? Math.round(basicSalary * 12)) : 0;
  if (basicComp && amounts[basicComp.id] == null) amounts[basicComp.id] = basicAnnual;

  // 2. Percentage earnings, before the gross that ESI needs
  for (const comp of components) {
    if (amounts[comp.id] != null) continue;
    if (comp.type !== "earning") continue;
    if (comp.calculation_type !== "percentage" || !comp.percentage_of) continue;
    amounts[comp.id] = computePercentageAmount(comp, basicAnnual, 0, rules);
  }
  const grossAnnual = grossOf(components, amounts);

  // 3. Everything else
  const pfWages = pfWagesAnnual(components, amounts, basicAnnual, rules);
  for (const comp of components) {
    if (amounts[comp.id] != null) continue;
    amounts[comp.id] = comp.calculation_type === "percentage" && comp.percentage_of
      ? computePercentageAmount(comp, basicAnnual, grossAnnual, rules, pfWages)
      : 0;
  }
  return amounts;
}

/** After an earning changes: percentage earnings first, then the rest from the new gross. */
export function recalcPercentages(components: StructureComponent[], amounts: AnnualAmounts, rules: StatutoryRules): AnnualAmounts {
  const updated = { ...amounts };
  const basicComp = components.find((c) => c.code === "BASIC");
  const basicAnnual = basicComp ? (updated[basicComp.id] || 0) : 0;
  const isPercentage = (c: StructureComponent) => c.calculation_type === "percentage" && !!c.percentage_of && c.code !== "BASIC";
  for (const comp of components) {
    if (comp.type === "earning" && isPercentage(comp)) updated[comp.id] = computePercentageAmount(comp, basicAnnual, 0, rules);
  }
  const grossAnnual = grossOf(components, updated);
  const pfWages = pfWagesAnnual(components, updated, basicAnnual, rules);
  for (const comp of components) {
    if (comp.type !== "earning" && isPercentage(comp)) updated[comp.id] = computePercentageAmount(comp, basicAnnual, grossAnnual, rules, pfWages);
  }
  return updated;
}

/** What is saved: monthly amounts, without the zeroes. */
export function toMonthly(amounts: AnnualAmounts): Array<{ componentId: string; amount: number }> {
  return Object.entries(amounts)
    .filter(([, amount]) => amount > 0)
    .map(([componentId, amount]) => ({ componentId, amount: Math.round((amount / 12) * 100) / 100 }));
}

/** Monthly totals, and the yearly CTC. */
export function summarise(components: Array<{ component_type: string; amount: string | number }>) {
  let totalEarnings = 0;
  let totalDeductions = 0;
  let employerContributions = 0;
  for (const c of components) {
    const amt = parseFloat(c.amount as string) || 0;
    if (c.component_type === "earning") totalEarnings += amt;
    else if (c.component_type === "deduction") totalDeductions += amt;
    else if (c.component_type === "employer_contribution") employerContributions += amt;
  }
  const grossSalary = totalEarnings;
  const netSalary = totalEarnings - totalDeductions;
  const monthlyCtc = grossSalary + employerContributions;
  return { totalEarnings, totalDeductions, employerContributions, netSalary, grossSalary, monthlyCtc, annualCtc: monthlyCtc * 12 };
}

/** The components HRMS starts with. */
export const STANDARD_COMPONENTS: Array<{
  name: string; code: string; type: "earning" | "deduction" | "employer_contribution"; percentageOf?: "BASIC" | "GROSS";
  defaultValue: number; isTaxable: boolean; isMandatory: boolean; displayOrder: number;
}> = [
  { name: "Basic Salary", code: "BASIC", type: "earning", defaultValue: 0, isTaxable: true, isMandatory: true, displayOrder: 1 },
  { name: "House Rent Allowance", code: "HRA", type: "earning", percentageOf: "BASIC", defaultValue: 40, isTaxable: true, isMandatory: true, displayOrder: 2 },
  { name: "Conveyance Allowance", code: "CONVEYANCE", type: "earning", defaultValue: 1600, isTaxable: false, isMandatory: false, displayOrder: 3 },
  { name: "Medical Allowance", code: "MEDICAL", type: "earning", defaultValue: 1250, isTaxable: true, isMandatory: false, displayOrder: 4 },
  { name: "Special Allowance", code: "SPECIAL", type: "earning", defaultValue: 0, isTaxable: true, isMandatory: false, displayOrder: 5 },
  { name: "Transport Allowance", code: "TRANSPORT", type: "earning", defaultValue: 0, isTaxable: true, isMandatory: false, displayOrder: 6 },
  { name: "Performance Bonus", code: "BONUS", type: "earning", defaultValue: 0, isTaxable: true, isMandatory: false, displayOrder: 7 },
  { name: "Provident Fund (PF)", code: "PF", type: "deduction", percentageOf: "BASIC", defaultValue: 12, isTaxable: false, isMandatory: true, displayOrder: 10 },
  { name: "Employee State Insurance", code: "ESI", type: "deduction", percentageOf: "GROSS", defaultValue: 0.75, isTaxable: false, isMandatory: false, displayOrder: 11 },
  { name: "Professional Tax", code: "PTAX", type: "deduction", defaultValue: 200, isTaxable: false, isMandatory: false, displayOrder: 12 },
  { name: "Income Tax (TDS)", code: "TDS", type: "deduction", defaultValue: 0, isTaxable: true, isMandatory: false, displayOrder: 13 },
  { name: "Insurance Premium", code: "INSURANCE", type: "deduction", defaultValue: 0, isTaxable: false, isMandatory: false, displayOrder: 14 },
  { name: "Loan Recovery", code: "LOAN", type: "deduction", defaultValue: 0, isTaxable: false, isMandatory: false, displayOrder: 15 },
  { name: "Employer PF Contribution", code: "EMP_PF", type: "employer_contribution", percentageOf: "BASIC", defaultValue: 12, isTaxable: false, isMandatory: true, displayOrder: 20 },
  { name: "Employer ESI Contribution", code: "EMP_ESI", type: "employer_contribution", percentageOf: "GROSS", defaultValue: 3.25, isTaxable: false, isMandatory: false, displayOrder: 21 },
  { name: "Gratuity", code: "GRATUITY", type: "employer_contribution", percentageOf: "BASIC", defaultValue: 4.81, isTaxable: false, isMandatory: true, displayOrder: 22 },
];
