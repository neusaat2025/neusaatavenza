/**
 * The HRMS payroll calculation, moved from `payroll.service.ts`.
 *
 * MOVED, NOT REWRITTEN. The formulas, their order and their rounding are the
 * HRMS ones, including some that look wrong. Changing one changes people's pay,
 * so it needs the owner's approval first. Only the data access is different:
 * HRMS read the database as it went, and here everything is passed in.
 *
 * The owner approved three changes (2026-12-01), each marked APPROVED CHANGE:
 * approved leave counts, other salary deductions are taken in full, and each
 * overtime claim uses its own rate. See approved-changes.test.ts. Since
 * 2026-12-12 a company may also choose PF on wages under the Code on Social
 * Security (the 50% rule) instead of basic.
 *
 * `payroll-golden.test.ts` compares this with answers saved from the real HRMS
 * code. See golden/README.md.
 */

import { codeWages, codeWagesByDefault, countsAsCodeWages } from "./salary-structure.js";

type Num = string | number | null | undefined;

export const round2 = (n: number): number => Math.round(n * 100) / 100;

/** The employee cannot be calculated. The text is what HRMS shows. */
export class PayrollCalculationError extends Error {}

/* ----------------------------------------------------------------- period */

export interface PayrollCycle {
  enabled?: boolean;
  cutoffDay?: Num;
  paymentDayRule?: string;
  paymentFixedDay?: Num;
  paymentOffsetDays?: Num;
}

/** Days in the range that fall on a working day of the week. */
export function getWorkingDaysInRange(startDate: Date, endDate: Date, workingDays?: number[]): number {
  const working = new Set(workingDays || [1, 2, 3, 4, 5]);
  let count = 0;
  const cur = new Date(startDate.getFullYear(), startDate.getMonth(), startDate.getDate());
  const end = new Date(endDate.getFullYear(), endDate.getMonth(), endDate.getDate());
  while (cur <= end) {
    if (working.has(cur.getDay())) count++;
    cur.setDate(cur.getDate() + 1);
  }
  return count;
}

/** Every day in the range. Pay is divided by this, so weekly offs are paid days. */
export function getCalendarDaysInRange(startDate: Date, endDate: Date): number {
  const start = new Date(startDate.getFullYear(), startDate.getMonth(), startDate.getDate());
  const end = new Date(endDate.getFullYear(), endDate.getMonth(), endDate.getDate());
  return Math.round((end.getTime() - start.getTime()) / (24 * 60 * 60 * 1000)) + 1;
}

const toISODate = (d: Date): string =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/**
 * The days a payroll month covers, and its payment date.
 *
 * Without a custom cycle it is the calendar month. With cut-off day N, it runs
 * from N+1 of the month before to N of this month.
 */
export function resolvePayrollPeriod(month: number, year: number, workingDaysArr: number[], cycle: PayrollCycle | null) {
  const cfg = cycle || {};
  const enabled = !!cfg.enabled;
  const rawCutoff = parseInt(String(cfg.cutoffDay ?? 25), 10);
  // Kept to 1..28, so every month has the day.
  const cutoffDay = Math.max(1, Math.min(28, isNaN(rawCutoff) ? 25 : rawCutoff));
  const paymentDayRule = cfg.paymentDayRule || "last_working_day";
  const paymentFixedDay = Math.max(1, Math.min(28, parseInt(String(cfg.paymentFixedDay ?? 1), 10) || 1));
  const paymentOffsetDays = Math.max(0, parseInt(String(cfg.paymentOffsetDays ?? 5), 10) || 0);

  let periodStart: Date;
  let periodEnd: Date;
  if (enabled) {
    periodEnd = new Date(year, month - 1, cutoffDay);
    const prev = new Date(year, month - 1, cutoffDay + 1);
    prev.setMonth(prev.getMonth() - 1);
    periodStart = prev;
  } else {
    periodStart = new Date(year, month - 1, 1);
    periodEnd = new Date(year, month, 0);
  }

  let paymentDate: Date;
  if (paymentDayRule === "fixed") {
    paymentDate = new Date(year, month - 1, paymentFixedDay);
  } else if (paymentDayRule === "offset") {
    paymentDate = new Date(periodEnd);
    paymentDate.setDate(paymentDate.getDate() + paymentOffsetDays);
  } else {
    const working = new Set(workingDaysArr);
    // Not in HRMS: with no working days at all, its loop never ends.
    if (!working.size) throw new PayrollCalculationError("Choose at least one working day.");
    const lastDay = new Date(year, month, 0);
    while (!working.has(lastDay.getDay())) lastDay.setDate(lastDay.getDate() - 1);
    paymentDate = lastDay;
  }

  return {
    enabled, periodStart, periodEnd, paymentDate,
    periodStartIso: toISODate(periodStart), periodEndIso: toISODate(periodEnd), paymentDateIso: toISODate(paymentDate),
  };
}

/* -------------------------------------------------------------------- tax */

export interface TaxSlab { income_from: Num; income_to?: Num; tax_rate: Num }
export interface SurchargeRule { income_from: Num; income_to?: Num; surcharge_rate: Num }
export interface TaxRegime {
  regime: string;
  is_default?: boolean;
  standard_deduction?: Num;
  rebate_87a_limit?: Num;
  rebate_87a_amount?: Num;
  cess_rate?: Num;
  slabs?: TaxSlab[];
  surcharge_rules?: SurchargeRule[];
}
export interface TaxSettings {
  /** The employee's verified declaration for the payroll month's financial year. */
  declaration: { regime?: string | null; total_declared?: Num } | null;
  /** The regimes of the active financial year, or null when no year is active. */
  regimes: TaxRegime[] | null;
}

const num = (v: Num): number => parseFloat(v as string);

/** Monthly income tax on a yearly amount, from the company's tax settings. */
export function calculateDynamicTDS(annualGross: number, tax: TaxSettings): number {
  const chosenRegime = tax.declaration?.regime || "new";
  const totalDeclaredDeductions = num(tax.declaration?.total_declared || "0");
  if (!tax.regimes) return calculateTDS(annualGross);

  const regimeConfig = tax.regimes.find((c) => c.regime === chosenRegime)
    || tax.regimes.find((c) => c.is_default)
    || tax.regimes[0];
  if (!regimeConfig?.slabs?.length) return calculateTDS(annualGross);

  const standardDeduction = num(regimeConfig.standard_deduction) || 0;
  // Declared deductions count in the old regime only.
  const deductionsAllowed = chosenRegime === "old" ? totalDeclaredDeductions : 0;
  const taxableIncome = Math.max(0, annualGross - standardDeduction - deductionsAllowed);

  let amount = 0;
  const slabs = [...regimeConfig.slabs].sort((a, b) => num(a.income_from) - num(b.income_from));
  for (const slab of slabs) {
    const from = num(slab.income_from) || 0;
    const to = slab.income_to ? num(slab.income_to) : Infinity;
    const rate = num(slab.tax_rate) || 0;
    if (taxableIncome > from) {
      const taxableInSlab = Math.min(taxableIncome, to) - from;
      amount += taxableInSlab * (rate / 100);
    }
  }

  // Rebate under section 87A
  const rebateLimit = num(regimeConfig.rebate_87a_limit) || 0;
  const rebateAmount = num(regimeConfig.rebate_87a_amount) || 0;
  if (rebateLimit > 0 && taxableIncome <= rebateLimit) amount = Math.max(0, amount - rebateAmount);

  if (regimeConfig.surcharge_rules?.length) {
    for (const rule of regimeConfig.surcharge_rules) {
      const from = num(rule.income_from) || 0;
      const to = rule.income_to ? num(rule.income_to) : Infinity;
      const rate = num(rule.surcharge_rate) || 0;
      if (taxableIncome > from && taxableIncome <= to) {
        amount += amount * (rate / 100);
        break;
      }
    }
  }

  // Health and education cess
  const cessRate = num(regimeConfig.cess_rate) || 4;
  amount = amount * (1 + cessRate / 100);
  return round2(amount / 12);
}

/** Monthly income tax when there are no tax settings: the new regime for 2025-26. */
export function calculateTDS(annualGross: number): number {
  let tax = 0;
  const taxableIncome = Math.max(0, annualGross - 75000);

  if (taxableIncome <= 400000) tax = 0;
  else if (taxableIncome <= 800000) tax = (taxableIncome - 400000) * 0.05;
  else if (taxableIncome <= 1200000) tax = 20000 + (taxableIncome - 800000) * 0.10;
  else if (taxableIncome <= 1600000) tax = 60000 + (taxableIncome - 1200000) * 0.15;
  else if (taxableIncome <= 2000000) tax = 120000 + (taxableIncome - 1600000) * 0.20;
  else if (taxableIncome <= 2400000) tax = 200000 + (taxableIncome - 2000000) * 0.25;
  else tax = 300000 + (taxableIncome - 2400000) * 0.30;

  // Rebate under section 87A
  if (taxableIncome <= 1200000) tax = 0;
  tax = tax * 1.04;
  return round2(tax / 12);
}

/** Maharashtra's slab, used when the salary has no PTAX amount. */
export function calculateProfessionalTax(monthlyGross: number): number {
  if (monthlyGross <= 7500) return 0;
  if (monthlyGross <= 10000) return 175;
  return 200;
}

/* ---------------------------------------------------------------- payslip */

export interface SalaryComponent {
  component_code: string | null; component_name: string; component_type: string; amount: Num;
  /** Counts as wages under the Code on Social Security. Null: decided by its code (codeWagesByDefault). */
  code_wages?: boolean | null;
}
export interface StatutoryRules {
  /**
   * `wageBasis`: what PF is worked out on. "basic" (the default) is HRMS: basic
   * only. "code" is the Code on Social Security, s.2(88): pay other than the
   * excluded allowances, plus what those have over half of the pay.
   */
  pf: { enabled: boolean; employeeRate: number; employerRate: number; ceilingBasic: number; wageBasis?: "basic" | "code" };
  esi: { enabled: boolean; employeeRate: number; employerRate: number; grossThreshold: number };
}
/** The HRMS defaults. */
export const DEFAULT_STATUTORY_RULES: StatutoryRules = {
  pf: { enabled: true, employeeRate: 12, employerRate: 12, ceilingBasic: 15000 },
  esi: { enabled: true, employeeRate: 0.75, employerRate: 3.25, grossThreshold: 21000 },
};

/** One-off amounts such as mileage, expenses and their corrections. */
export interface VariablePayments {
  total: number; incomeTax: number; taxableYearToDate: number; pf: number; esi: number; professionalTax: number;
  lines: Record<string, number>;
  /**
   * Incentive and commission not ticked for PF: remuneration the Code on Wages
   * excludes from wages, so it counts in the total for the 50% rule, and it
   * counts toward a commission-based person's minimum wage. Reimbursements are
   * never in it.
   */
  remuneration?: number;
  /** All incentive and commission, PF ticked or not: it counts toward a commission-based person's minimum wage. */
  incentive?: number;
}
export const NO_VARIABLE_PAYMENTS: VariablePayments = { total: 0, incomeTax: 0, taxableYearToDate: 0, pf: 0, esi: 0, professionalTax: 0, lines: {} };

export interface PayrollInput {
  month: number;
  year: number;
  /** Replaces the days in the period, for a manual adjustment. */
  totalWorkingDays?: number;
  notes?: string | null;
  employee: { name: string; code: string };
  components: SalaryComponent[];
  /** Used only when there are no components. */
  fallbackSalary?: { basic?: Num; hra?: Num; allowances?: Record<string, Num> | null };
  workingDays?: number[];
  cycle: PayrollCycle | null;
  /** Counted on working days of the week only, for the period above. */
  attendance: { present_days?: Num; half_days?: Num; leave_days?: Num; absent_days?: Num } | null;
  /** From pay-days.ts. `change` is added to the paid days, and `unpaid` (LWP) is never paid. */
  approvedLeave?: { change: number; unpaid: number };
  /** Holidays on working days of the week. */
  holidays: number;
  /**
   * Pay from attendance even when there is none. HRMS does this for people whose
   * field days become attendance. Anybody else with none gets the full month.
   */
  alwaysUseAttendance: boolean;
  statutory: StatutoryRules;
  /** Approved claims. */
  overtime: ReadonlyArray<{ hours: number; rate: number }>;
  compOffDays: number;
  variable: VariablePayments;
  tax: TaxSettings;
  /**
   * Commission-based people only: the month's minimum wage, before pro-rating
   * by paid days. When fixed pay and incentives fall short, the gap is paid as
   * "Minimum wage top-up" (Code on Wages: no employee below the minimum).
   */
  minimumWage?: number | null;
  /**
   * Income tax on one-off pay (approved 2026-12-14). Left out, the tax is taken
   * in the month paid, as before. `history` is what earlier payslips of the
   * financial year recorded (taxable one-off pay and the tax taken on it).
   */
  oneOffTax?: { mode: "at_once" | "spread"; monthsLeft: number; history: { taxable: number; taken: number } | null };
}

export const MINIMUM_WAGE_TOP_UP = "Minimum wage top-up";

/** Worked out by payroll itself, so the amounts on the salary are not taken as well. */
const CALCULATED_DEDUCTIONS = new Set(["PF", "ESI", "PTAX", "TDS"]);

const whole = (v: Num): number => parseInt(String(v || "0"), 10);

/** One payslip, in the same steps and order as HRMS `processPayroll`. */
export function calculatePayroll(input: PayrollInput) {
  const { month, year, variable, employee } = input;

  // 1. Salary from the CTC components
  let basic = 0;
  let hra = 0;
  let allowances: Record<string, Num> = {};
  let totalAllowances = 0;
  let ctcGross = 0;
  let ctcProfessionalTax: number | null = null;
  const otherDeductions: Record<string, number> = {};
  /** For PF under the Code: HRA and the allowances that count as wages. */
  let hraIsWages = false;
  const wageAllowances = new Set<string>();
  if (input.components.length > 0) {
    for (const comp of input.components) {
      const amount = num(comp.amount) || 0;
      const code = (comp.component_code || "").toUpperCase();
      if (comp.component_type === "deduction") {
        if (code === "PTAX") ctcProfessionalTax = amount;
        // APPROVED CHANGE: HRMS never took these.
        else if (!CALCULATED_DEDUCTIONS.has(code) && round2(amount) > 0) otherDeductions[comp.component_name] = round2(amount);
        continue;
      }
      if (comp.component_type !== "earning") continue;
      if (code === "BASIC") basic = amount;
      else if (code === "HRA") {
        hra = amount;
        hraIsWages = countsAsCodeWages(code, comp.code_wages);
      } else {
        allowances[comp.component_name] = amount;
        totalAllowances += amount;
        if (countsAsCodeWages(code, comp.code_wages)) wageAllowances.add(comp.component_name);
      }
    }
  } else {
    basic = num(input.fallbackSalary?.basic) || 0;
    hra = num(input.fallbackSalary?.hra) || 0;
    allowances = input.fallbackSalary?.allowances || {};
    for (const key of Object.keys(allowances)) if (codeWagesByDefault(key)) wageAllowances.add(key);
    totalAllowances = Object.values(allowances).reduce<number>((sum, val) => sum + (num(val) || 0), 0);
  }
  ctcGross = basic + hra + totalAllowances;
  if (ctcGross <= 0) {
    throw new PayrollCalculationError(`No CTC or salary configured for ${employee.name} (${employee.code}). Please set up CTC components first.`);
  }

  // 2. The period
  const workingDaysArr = input.workingDays || [1, 2, 3, 4, 5];
  const period = resolvePayrollPeriod(month, year, workingDaysArr, input.cycle);
  const calendarDaysInPeriod = getCalendarDaysInRange(period.periodStart, period.periodEnd);
  const scheduledWorkingDays = getWorkingDaysInRange(period.periodStart, period.periodEnd, workingDaysArr);
  const weekOffDays = calendarDaysInPeriod - scheduledWorkingDays;
  const totalWorkingDays = input.totalWorkingDays || calendarDaysInPeriod;
  const holidayCount = input.holidays;

  // 3. Attendance
  const presentDays = whole(input.attendance?.present_days);
  const halfDays = whole(input.attendance?.half_days);
  const leaveDays = whole(input.attendance?.leave_days);
  const absentDays = whole(input.attendance?.absent_days);

  // 4. Payable days. Weekly offs and holidays are always paid.
  const hasAttendance = presentDays + halfDays + leaveDays + absentDays > 0;
  const useRecordedAttendance = hasAttendance || input.alwaysUseAttendance;
  // APPROVED CHANGE: approved leave counts, and LWP is never paid. It does not
  // count as attendance, so people without any still get the full month.
  const leave = input.approvedLeave ?? { change: 0, unpaid: 0 };
  const mostDays = Math.max(0, totalWorkingDays - leave.unpaid);
  const payableDays = useRecordedAttendance
    ? Math.min(mostDays, presentDays + (halfDays * 0.5) + leaveDays + weekOffDays + holidayCount + leave.change)
    : mostDays;
  const lossOfPayDays = Math.max(0, totalWorkingDays - payableDays);

  const leaveNote = (leave.change ? ` | Approved leave: ${leave.change > 0 ? "+" : ""}${leave.change} days` : "") +
    (leave.unpaid ? ` | Leave without pay: ${leave.unpaid} days` : "");

  // 5. Each component for the payable days
  const ratio = totalWorkingDays > 0 ? payableDays / totalWorkingDays : 0;
  const proRatedBasic = round2(basic * ratio);
  const proRatedHra = round2(hra * ratio);
  const proRatedAllowances: Record<string, number> = {};
  let proRatedTotalAllowances = 0;
  for (const [key, val] of Object.entries(allowances)) {
    const amt = round2((Number(val) || 0) * ratio);
    proRatedAllowances[key] = amt;
    proRatedTotalAllowances += amt;
  }
  const fixedGross = round2(proRatedBasic + proRatedHra + proRatedTotalAllowances);
  for (const [label, amount] of Object.entries(variable.lines)) proRatedAllowances[label] = round2((proRatedAllowances[label] ?? 0) + amount);
  // APPROVED CHANGE (2026-12-14): commission-based people are topped up to the
  // minimum wage for the days paid. HRMS had no such floor. The top-up is pay
  // for work, so PF, ESI and PT count it; income tax takes it once.
  const remuneration = Math.max(0, variable.remuneration ?? 0);
  const minimumForDays = input.minimumWage && input.minimumWage > 0 ? round2(input.minimumWage * ratio) : 0;
  const topUp = Math.max(0, round2(minimumForDays - fixedGross - Math.max(0, variable.incentive ?? variable.remuneration ?? 0)));
  if (topUp > 0) proRatedAllowances[MINIMUM_WAGE_TOP_UP] = topUp;
  const grossSalary = round2(fixedGross + variable.total + topUp);
  if (grossSalary < 0) throw new PayrollCalculationError("The approved adjustment exceeds this cycle earnings; select another HR-approved adjustment cycle");

  // 6. Statutory deductions
  const pfRule = input.statutory.pf;
  const esiRule = input.statutory.esi;
  // APPROVED CHANGE (2026-12-12): a company may choose PF on wages under the Code; HRMS took basic only.
  // APPROVED CHANGE (2026-12-14): under the Code, incentive and commission are
  // excluded remuneration, so they join the total the 50% rule looks at.
  const pfWages = pfRule.wageBasis === "code"
    ? codeWages(round2(proRatedBasic + (hraIsWages ? proRatedHra : 0) + [...wageAllowances].reduce((sum, k) => sum + (proRatedAllowances[k] ?? 0), 0) + topUp), round2(fixedGross + topUp + remuneration))
    : round2(proRatedBasic + topUp);
  const pfBase = Math.max(0, Math.min(pfWages + variable.pf, pfRule.ceilingBasic));
  const pf = pfRule.enabled ? round2(pfBase * (pfRule.employeeRate / 100)) : 0;
  const esiBase = Math.max(0, round2(fixedGross + variable.esi + topUp));
  const esi = esiRule.enabled && esiBase <= esiRule.grossThreshold ? round2(esiBase * (esiRule.employeeRate / 100)) : 0;
  // APPROVED CHANGE (2026-12-06): PT is the state's monthly slab amount, so the
  // salary's PT is taken in full in any month with pay. HRMS reduced it by the
  // paid-days ratio (200 became 183.33 with 2.5 unpaid days).
  const professionalTax = ctcProfessionalTax !== null
    ? (fixedGross + variable.professionalTax + topUp > 0 ? round2(ctcProfessionalTax) : 0)
    : calculateProfessionalTax(Math.max(0, fixedGross + variable.professionalTax + topUp));

  // 6b. Overtime, before income tax because it is taxable
  const hourlyRate = scheduledWorkingDays > 0 ? ctcGross / (scheduledWorkingDays * 8) : 0;
  // APPROVED CHANGE: HRMS used the average rate. Hours with the same rate are
  // added first, so the amount is exactly HRMS's when there is only one rate.
  const hoursByRate = new Map<number, number>();
  for (const { hours, rate } of input.overtime) hoursByRate.set(rate, (hoursByRate.get(rate) ?? 0) + hours);
  const otHours = round2(input.overtime.reduce((sum, o) => sum + o.hours, 0));
  const otAmount = round2([...hoursByRate].reduce((sum, [rate, hours]) => sum + round2(hours) * hourlyRate * rate, 0));

  const annualGrossForTds = (fixedGross + otAmount) * 12;
  const tds12 = (annual: number) => calculateDynamicTDS(annual, input.tax);
  const baseTds = tds12(annualGrossForTds);
  // A one-off amount is taxed once, not as if it were paid twelve times.
  const variableBaseline = variable.taxableYearToDate === 0 ? baseTds : tds12(Math.max(0, annualGrossForTds + variable.taxableYearToDate));
  const oneOffTaxable = variable.incomeTax + topUp;
  const spread = input.oneOffTax?.mode === "spread" ? input.oneOffTax : null;
  let variableTds: number;
  if (spread) {
    // APPROVED CHANGE (2026-12-14), a company's choice: the year's extra tax on
    // one-off pay, less what earlier payslips took, over the months left. Later
    // months keep taking it with no one-off pay of their own.
    const earlier = spread.history ? spread.history.taxable : variable.taxableYearToDate;
    const due = (tds12(Math.max(0, annualGrossForTds + earlier + oneOffTaxable)) - baseTds) * 12;
    const taken = spread.history ? spread.history.taken : (tds12(Math.max(0, annualGrossForTds + earlier)) - baseTds) * 12;
    variableTds = round2(Math.max(0, due - taken) / Math.max(1, spread.monthsLeft));
  } else {
    variableTds = oneOffTaxable === 0
      ? 0
      : round2((tds12(Math.max(0, annualGrossForTds + variable.taxableYearToDate + oneOffTaxable)) - variableBaseline) * 12);
  }
  const tds = Math.max(0, round2(baseTds + variableTds));

  const totalDeductions = round2(pf + esi + professionalTax + tds);
  const netSalary = round2(grossSalary - totalDeductions);

  // 7. Employer contributions
  const employerPf = pfRule.enabled ? round2(pfBase * (pfRule.employerRate / 100)) : 0;
  const employerEsi = esiRule.enabled && esiBase <= esiRule.grossThreshold ? round2(esiBase * (esiRule.employerRate / 100)) : 0;

  const netSalaryWithOt = round2(netSalary + otAmount);
  if (variable.total < 0 && netSalaryWithOt < 0) {
    throw new PayrollCalculationError("Negative payroll adjustment exceeds payable earnings. Select a later open cycle.");
  }

  // APPROVED CHANGE: taken in full, after the HRMS amounts are worked out.
  const otherTotal = round2(Object.values(otherDeductions).reduce((sum, v) => sum + v, 0));
  const finalNet = round2(netSalaryWithOt - otherTotal);
  if (otherTotal > 0 && finalNet < 0) {
    throw new PayrollCalculationError(`The deductions on ${employee.name}'s salary are more than this month's pay. Reduce them on the salary, then generate the payslip again.`);
  }

  return {
    month, year,
    basicSalary: proRatedBasic, hra: proRatedHra, allowances: proRatedAllowances, grossSalary,
    pf, esi, tds, professionalTax, employerPf, employerEsi, ctcGross: round2(ctcGross),
    /** The wage PF was worked out on, after the limit (2026-12-12, for the PF register). */
    pfWages: pfRule.enabled ? round2(pfBase) : 0,
    otherDeductions, totalDeductions: round2(totalDeductions + otherTotal), netSalary: finalNet,
    totalWorkingDays, daysWorked: payableDays, lossOfPayDays,
    otAmount, compOffDaysGranted: input.compOffDays,
    /** Kept on the payslip, so later months can spread the tax (only when asked for). */
    ...(input.oneOffTax ? { oneOffTax: { taxable: round2(oneOffTaxable), taken: variableTds } } : {}),
    periodStart: period.periodStartIso, periodEnd: period.periodEndIso, paymentDate: period.paymentDateIso,
    notes: input.notes || (useRecordedAttendance
      ? `Period: ${period.periodStartIso} → ${period.periodEndIso} | ` +
        `Attendance: ${presentDays}P + ${halfDays}H + ${leaveDays}L + ${weekOffDays} week-offs + ${holidayCount} holidays = ${payableDays} payable / ${totalWorkingDays} calendar days` +
        leaveNote +
        (otAmount > 0 ? ` | OT: ${otHours}h = ₹${otAmount}` : "") +
        (input.compOffDays > 0 ? ` | Comp-off: ${input.compOffDays} days` : "") +
        (topUp > 0 ? ` | Minimum wage top-up: ₹${topUp}` : "") +
        (spread && variableTds > 0 ? ` | Tax on one-off pay, spread: ₹${variableTds} this month` : "")
      : `Period: ${period.periodStartIso} → ${period.periodEndIso} | ` +
        `No attendance records found — full month assumed (${totalWorkingDays} calendar days)${leaveNote}`),
  };
}
export type Payslip = ReturnType<typeof calculatePayroll>;
