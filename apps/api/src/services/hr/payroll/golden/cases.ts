/**
 * The made-up employees used to compare Avenza's payroll with HRMS.
 *
 * The same seed always gives the same cases, so only HRMS's answers are saved
 * (answers.json). Changing anything here means making the answers again, see
 * README.md.
 */
import type { PayrollInput, TaxRegime } from "../payroll-calculation.js";
import type { StatutoryRules } from "../payroll-calculation.js";
import type { StructureComponent } from "../salary-structure.js";

export const PAYROLL_CASES = 3000;
export const STRUCTURE_CASES = 600;

/** A small, fixed random number generator (mulberry32). */
function random(seed: number) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (min: number, max: number) => min + Math.floor(next() * (max - min + 1));
  return {
    int,
    chance: (p: number) => next() < p,
    pick: <T>(list: readonly T[]): T => list[int(0, list.length - 1)]!,
    money: (min: number, max: number) => (next() * (max - min) + min).toFixed(2),
  };
}
type Random = ReturnType<typeof random>;

function statutory(r: Random): StatutoryRules {
  if (r.chance(0.6)) {
    return {
      pf: { enabled: true, employeeRate: 12, employerRate: 12, ceilingBasic: 15000 },
      esi: { enabled: true, employeeRate: 0.75, employerRate: 3.25, grossThreshold: 21000 },
    };
  }
  return {
    pf: { enabled: r.chance(0.7), employeeRate: r.pick([10, 12]), employerRate: r.pick([12, 13]), ceilingBasic: r.pick([0, 15000, 25000, 10_000_000]) },
    esi: { enabled: r.chance(0.7), employeeRate: r.pick([0.75, 1]), employerRate: r.pick([3.25, 4.75]), grossThreshold: r.pick([0, 21000, 25000]) },
  };
}

const slab = (from: number, to: number | null, rate: number) =>
  ({ income_from: from.toFixed(2), income_to: to === null ? null : to.toFixed(2), tax_rate: rate.toFixed(2) });
const SURCHARGE = [
  { income_from: "5000000.00", income_to: "10000000.00", surcharge_rate: "10.00" },
  { income_from: "10000000.00", income_to: "20000000.00", surcharge_rate: "15.00" },
  { income_from: "20000000.00", income_to: null, surcharge_rate: "25.00" },
];
function regimes(r: Random): TaxRegime[] {
  const fresh: TaxRegime = {
    regime: "new", is_default: true, standard_deduction: "75000.00", rebate_87a_limit: "1200000.00", rebate_87a_amount: "60000.00", cess_rate: "4.00",
    slabs: [
      slab(0, 400000, 0), slab(400000, 800000, 5), slab(800000, 1200000, 10), slab(1200000, 1600000, 15),
      slab(1600000, 2000000, 20), slab(2000000, 2400000, 25), slab(2400000, null, 30),
    ],
    surcharge_rules: SURCHARGE,
  };
  const old: TaxRegime = {
    regime: "old", is_default: false, standard_deduction: "50000.00", rebate_87a_limit: "500000.00", rebate_87a_amount: "12500.00", cess_rate: r.pick(["4.00", "0.00", "3.50"]),
    slabs: [slab(1000000, null, 30), slab(0, 250000, 0), slab(500000, 1000000, 20), slab(250000, 500000, 5)], // out of order on purpose
    surcharge_rules: r.chance(0.8) ? SURCHARGE : [],
  };
  const kind = r.int(0, 9);
  if (kind === 0) return [];
  if (kind === 1) return [{ ...fresh, slabs: [] }];
  if (kind === 2) return [old]; // the chosen regime may be missing
  if (kind === 3) return [old, { ...fresh, is_default: false }];
  return [fresh, old];
}

/** Overtime is as HRMS gives it: total hours, and the average rate. */
export type PayrollCase = Omit<PayrollInput, "overtime"> & { overtime: { totalOtHours: number; otRate: number } };

/** One month for one made-up employee. */
export function payrollCase(index: number): PayrollCase {
  const r = random(1000 + index);
  const size = r.pick([6000, 9000, 14000, 20000, 22000, 45000, 100000, 180000, 600000, 2600000]);
  const components: PayrollInput["components"] = [];
  const add = (component_code: string | null, component_name: string, component_type: string, amount: string) =>
    components.push({ component_code, component_name, component_type, amount });
  const salaryKind = r.int(0, 19);
  if (salaryKind > 1) {
    add(r.pick(["BASIC", "basic", "BASIC"]), "Basic Salary", "earning", r.money(size * 0.3, size));
    if (r.chance(0.85)) add("HRA", "House Rent Allowance", "earning", r.money(0, size * 0.4));
    if (r.chance(0.6)) add("CONVEYANCE", "Conveyance Allowance", "earning", "1600.00");
    if (r.chance(0.5)) add("SPECIAL", "Special Allowance", "earning", r.money(0, size * 0.5));
    if (r.chance(0.1)) add(null, "Old allowance", "earning", "333.33");
    if (r.chance(0.5)) add("PTAX", "Professional Tax", "deduction", r.pick(["200.00", "0.00", "208.33"]));
    if (r.chance(0.5)) add("PF", "Provident Fund (PF)", "deduction", "1800.00");
    if (r.chance(0.3)) add("LOAN", "Loan Recovery", "deduction", r.money(500, 5000));
    if (r.chance(0.5)) add("EMP_PF", "Employer PF Contribution", "employer_contribution", "1800.00");
  } else if (salaryKind === 1) {
    add("PTAX", "Professional Tax", "deduction", "200.00"); // no earnings at all
  }

  const days = r.int(0, 26);
  const present = r.int(0, days);
  const half = r.int(0, Math.min(5, days - present));
  const leave = r.int(0, Math.min(6, days - present - half));
  const attendanceKind = r.int(0, 9);
  const asRead = (n: number) => (r.chance(0.5) ? n : String(n)); // as PostgreSQL returns them, or as text
  const attendance = attendanceKind === 0 ? null : attendanceKind === 1
    ? { present_days: "0", half_days: "0", leave_days: "0", absent_days: "0" }
    : { present_days: asRead(present), half_days: asRead(half), leave_days: asRead(leave), absent_days: asRead(days - present - half - leave) };

  const cycleKind = r.int(0, 4);
  const cycle = cycleKind === 0 ? null : {
    enabled: cycleKind > 1, cutoffDay: r.pick([25, "20", 1, 28, 31, 0, "x"]), paymentDayRule: r.pick(["last_working_day", "fixed", "offset", undefined]),
    paymentFixedDay: r.pick([1, 5, 40, "7"]), paymentOffsetDays: r.pick([0, 5, "10", -3]),
  };

  const variableKind = r.int(0, 9);
  const amount = variableKind < 6 ? 0 : variableKind < 9 ? Number(r.money(100, 20000)) : -Number(r.money(50, size));
  const treated = (p: number) => (amount && r.chance(p) ? amount : 0);

  return {
    month: r.int(1, 12), year: r.pick([2024, 2025, 2026, 2027, 2028]),
    totalWorkingDays: r.chance(0.1) ? r.pick([26, 30, 15]) : undefined,
    notes: r.chance(0.05) ? "Checked by hand" : undefined,
    employee: { name: "Asha Rao", code: "EMP-1" },
    components,
    fallbackSalary: salaryKind === 0
      ? r.pick([{}, { basic: "15000.00", hra: "6000.00", allowances: { Travel: "1200.50", Phone: 300 } }, { basic: "8000", hra: null, allowances: null }])
      : undefined,
    workingDays: r.pick([[1, 2, 3, 4, 5], [1, 2, 3, 4, 5, 6], [0, 1, 2, 3, 4, 5, 6], [1, 2, 3, 4, 5, 6], [0, 1, 2, 3, 4]]),
    cycle, attendance, holidays: r.int(0, 3), alwaysUseAttendance: r.chance(0.15),
    statutory: statutory(r),
    overtime: r.chance(0.35) ? { totalOtHours: r.int(1, 120) / 4, otRate: r.pick([1.5, 2, 1, 1.75]) } : { totalOtHours: 0, otRate: 1.5 },
    compOffDays: r.pick([0, 0, 0, 0.5, 1, 2]),
    variable: {
      total: amount, incomeTax: treated(0.6), pf: treated(0.3), esi: treated(0.3), professionalTax: treated(0.3),
      taxableYearToDate: amount && r.chance(0.5) ? Number(r.money(0, 60000)) : 0,
      // Sometimes the same name as a salary allowance, so the two are added together.
      lines: amount ? { [r.pick(["Mileage · Avenza", "Special Allowance"])]: amount } : {},
    },
    tax: {
      declaration: r.chance(0.5) ? { regime: r.pick(["old", "new", null]), total_declared: r.pick(["150000.00", "0", null, "480000.50"]) } : null,
      regimes: r.chance(0.25) ? null : regimes(r),
    },
  };
}

/** Filling in one salary, then changing an earning. */
export function structureCase(index: number) {
  const r = random(900_000 + index);
  const components: StructureComponent[] = [];
  const add = (code: string, type: string, percentage_of: string | null, value: number | string | null) =>
    components.push({ id: `c${components.length}`, code, type, calculation_type: percentage_of ? "percentage" : "fixed", percentage_of, default_value: value });
  if (!r.chance(0.05)) add("BASIC", "earning", null, r.pick(["0.00", "12500.00", r.money(5000, 90000)]));
  add("HRA", "earning", "BASIC", r.pick(["40.00", "50.00"]));
  if (r.chance(0.7)) add("CONVEYANCE", "earning", null, "1600.00");
  if (r.chance(0.3)) add("SPECIAL", "earning", r.pick([null, "GROSS", "BASIC"]), r.pick(["10.00", null]));
  add("PF", "deduction", "BASIC", "12.00");
  add("ESI", "deduction", "GROSS", "0.75");
  if (r.chance(0.6)) add("PTAX", "deduction", null, "200.00");
  if (r.chance(0.2)) add("OTHER", "deduction", "HRA", "5.00"); // only BASIC and GROSS can be used
  add("EMP_PF", "employer_contribution", "BASIC", "12.00");
  add("EMP_ESI", "employer_contribution", "GROSS", "3.25");
  add("GRATUITY", "employer_contribution", "BASIC", "4.81");
  const existing = r.chance(0.5)
    ? components.filter(() => r.chance(0.6)).map((c) => ({ component_id: c.id, amount: r.money(0, 60000) }))
    : [];
  const earnings = components.filter((c) => c.type === "earning");
  return {
    components, existing, basicSalary: r.pick([0, 18000, 25000.5]), rules: statutory(r),
    change: { id: r.pick(earnings).id, value: r.int(0, 2_400_000) },
  };
}
