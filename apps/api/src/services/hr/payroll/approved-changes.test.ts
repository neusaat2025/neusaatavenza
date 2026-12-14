import { describe, expect, it } from "vitest";
import { countPayDays, leaveOn, type PayDay } from "./pay-days.js";
import { DEFAULT_STATUTORY_RULES, NO_VARIABLE_PAYMENTS, calculatePayroll, type PayrollInput } from "./payroll-calculation.js";

/** The owner's approved pay changes (2026-12-01). Everything else must match HRMS: payroll-golden.test.ts. */

const WEEK = [1, 2, 3, 4, 5];
/** June 2026: 30 days, 22 of them Monday to Friday. */
const june = (change: (day: number) => Partial<PayDay> = () => ({})): PayDay[] =>
  Array.from({ length: 30 }, (_, i) => ({
    date: `2026-06-${String(i + 1).padStart(2, "0")}`, status: null, paidLeave: 0, unpaidLeave: 0, holidays: 0, field: null, deviceReview: false, ...change(i + 1),
  }));
const weekday = (n: number) => WEEK.includes(new Date(Date.UTC(2026, 5, n)).getUTCDay());
/** Present on every working day except the ones given. */
const presentExcept = (other: Record<number, Partial<PayDay>>) => june((n) => ({ ...(weekday(n) ? { status: "present" as const } : {}), ...other[n] }));

function pay(days: PayDay[], { fieldStaff = false, ...extra }: Partial<PayrollInput> & { fieldStaff?: boolean } = {}) {
  const { attendance, holidays, approvedLeave } = countPayDays(days, WEEK, fieldStaff);
  return calculatePayroll({
    month: 6, year: 2026, employee: { name: "Asha Rao", code: "E1" },
    components: [{ component_code: "BASIC", component_name: "Basic", component_type: "earning", amount: "30000.00" }],
    workingDays: WEEK, cycle: null, attendance, holidays, approvedLeave, alwaysUseAttendance: fieldStaff, statutory: DEFAULT_STATUTORY_RULES,
    overtime: [], compOffDays: 0, variable: NO_VARIABLE_PAYMENTS, tax: { declaration: null, regimes: null }, ...extra,
  });
}

describe("1. approved leave counts without HR marking the day", () => {
  it("pays approved leave, and leaves LWP unpaid", () => {
    expect(pay(presentExcept({ 3: { status: null } })).daysWorked).toBe(29); // as in HRMS: nothing marked, so not paid
    expect(pay(presentExcept({ 3: { status: null, paidLeave: 1 } })).daysWorked).toBe(30);
    expect(pay(presentExcept({ 3: { status: null, unpaidLeave: 1 } }))).toMatchObject({ daysWorked: 29, lossOfPayDays: 1, grossSalary: 29000 });
    expect(pay(presentExcept({ 3: { status: "absent", paidLeave: 1 } })).daysWorked).toBe(30);
    expect(pay(presentExcept({ 3: { status: "absent" } })).daysWorked).toBe(29);
  });

  it("counts half days as half, and never pays more than a whole day", () => {
    expect(pay(presentExcept({ 3: { status: null, paidLeave: 0.5 } })).daysWorked).toBe(29.5);
    expect(pay(presentExcept({ 3: { status: "half_day", paidLeave: 0.5 } })).daysWorked).toBe(30);
    // Worked another day's worth of hours? Still one day. Absent on the 4th shows any extra.
    expect(pay(presentExcept({ 3: { status: "half_day", paidLeave: 1 }, 4: { status: "absent" } })).daysWorked).toBe(29);
    expect(pay(presentExcept({ 3: { status: "present", paidLeave: 1 }, 4: { status: "absent" } })).daysWorked).toBe(29);
    expect(pay(presentExcept({ 3: { status: "half_day", unpaidLeave: 0.5 } })).daysWorked).toBe(29.5);
    expect(pay(presentExcept({ 3: { status: null, paidLeave: 0.5, unpaidLeave: 0.5 } })).daysWorked).toBe(29.5);
  });

  it("does not count leave twice on a marked day, a weekly off or a holiday", () => {
    const absent = { 4: { status: "absent" as const } };
    expect(pay(presentExcept({ 3: { status: "on_leave", paidLeave: 1 }, ...absent })).daysWorked).toBe(29);
    expect(pay(presentExcept({ 3: { status: null, holidays: 1, paidLeave: 1 }, ...absent })).daysWorked).toBe(29);
    expect(pay(presentExcept({ 3: { status: "on_leave", holidays: 1 }, ...absent })).daysWorked).toBe(29);
    expect(pay(presentExcept({ 6: { paidLeave: 1 }, ...absent })).daysWorked).toBe(29); // a Saturday
    expect(pay(presentExcept({ 6: { unpaidLeave: 1 }, 3: { holidays: 1, status: null, unpaidLeave: 1 } })).daysWorked).toBe(30);
  });

  it("never pays LWP, even when HR marked the day as leave", () => {
    expect(pay(presentExcept({ 3: { status: "on_leave" } })).daysWorked).toBe(30); // as in HRMS
    expect(pay(presentExcept({ 3: { status: "on_leave", unpaidLeave: 1 } })).daysWorked).toBe(29);
    expect(pay(presentExcept({ 3: { status: "on_leave", unpaidLeave: 0.5 } })).daysWorked).toBe(29.5);
    // Working on a holiday is paid twice in HRMS, which would hide the LWP.
    expect(pay(presentExcept({ 3: { status: null, unpaidLeave: 1 }, 4: { holidays: 1 } })).daysWorked).toBe(29);
  });

  it("still pays the full month to people with no attendance, whatever leave they took", () => {
    expect(pay(june())).toMatchObject({ daysWorked: 30, lossOfPayDays: 0 });
    expect(pay(june((n) => (n === 3 ? { paidLeave: 1 } : {})))).toMatchObject({ daysWorked: 30, grossSalary: 30000 });
    expect(pay(june((n) => (n === 3 ? { unpaidLeave: 1 } : {})))).toMatchObject({ daysWorked: 29, lossOfPayDays: 1, grossSalary: 29000 });
  });

  it("reads half days of different kinds on one date", () => {
    const r = (leaveType: string, halfDay: string | null, startDate = "2026-06-03", endDate = startDate) => ({ leaveType, halfDay, startDate, endDate });
    expect(leaveOn("2026-06-03", [r("CL", "first_half"), r("LWP", "second_half")])).toEqual({ paidLeave: 0.5, unpaidLeave: 0.5 });
    expect(leaveOn("2026-06-03", [r("WFH", null)])).toEqual({ paidLeave: 1, unpaidLeave: 0 });
    expect(leaveOn("2026-06-03", [r("LWP", null), r("SL", null)])).toEqual({ paidLeave: 1, unpaidLeave: 0 });
    expect(leaveOn("2026-06-05", [r("LWP", null, "2026-06-01", "2026-06-04")])).toEqual({ paidLeave: 0, unpaidLeave: 0 });
    expect(leaveOn("2026-06-04", [r("LWP", null, "2026-06-01", "2026-06-04")])).toEqual({ paidLeave: 0, unpaidLeave: 1 });
  });
});

describe("field staff, as in HRMS", () => {
  const field = (outcome: string, reason: string | null = null, stale = false) => ({ field: { outcome, reason, stale } });

  it("pays nothing for days nobody recorded, and each holiday once", () => {
    expect(pay(june(), { fieldStaff: true })).toMatchObject({ daysWorked: 8, lossOfPayDays: 22 });
    const worked = { 3: { holidays: 2, status: "present" as const }, 4: { status: "absent" as const } };
    expect(pay(presentExcept(worked), { fieldStaff: true }).daysWorked).toBe(29);
    expect(pay(presentExcept(worked)).daysWorked).toBe(30); // everybody else, as in HRMS
    expect(pay(presentExcept({ 3: { status: null, paidLeave: 1 } }), { fieldStaff: true }).daysWorked).toBe(30);
  });

  it("stops for days HR must settle, but not for days that were simply not worked", () => {
    const days = presentExcept({
      1: { status: null, ...field("review", "leave") }, 2: { status: null, ...field("counted", null, true) }, 3: { status: null, ...field("waiting", "calculation_failed") },
      4: { status: "holiday" }, 5: { status: null, ...field("waiting", "waiting_dcr") }, 8: { status: null }, 9: { status: null, deviceReview: true }, 10: field("counted"),
    });
    const result = countPayDays(days, WEEK, true);
    expect(result.blocking.map((b) => `${b.date.slice(8)} ${b.reason}`)).toEqual(["01 field_review", "02 field_recheck", "03 field_check_failed", "04 holiday_not_in_calendar"]);
    expect(result.advisory.map((a) => `${a.date.slice(8)} ${a.reason}`)).toEqual(expect.arrayContaining(["05 field_waiting", "08 not_marked", "09 device_review"]));
    expect(countPayDays(days, WEEK, false).blocking).toEqual([]);
    expect(countPayDays(june(), WEEK, false).advisory).toEqual([]); // the full month is paid, so nothing is missing
  });
});

describe("2. other salary deductions are taken in full", () => {
  const salary = (...deductions: Array<[string | null, string, string]>) => [
    { component_code: "BASIC", component_name: "Basic", component_type: "earning", amount: "30000.00" },
    ...deductions.map(([component_code, component_name, amount]) => ({ component_code, component_name, component_type: "deduction", amount })),
  ];

  it("takes them whatever the unpaid days, and leaves tax alone", () => {
    const days = presentExcept({ 3: { status: "absent" } });
    const before = pay(days, { components: salary() });
    const after = pay(days, { components: salary(["LOAN", "Loan Recovery", "2000.00"], ["INSURANCE", "Insurance Premium", "499.50"], [null, "Canteen", "100"], ["GIFT", "Gift", "0.00"]) });
    expect(after.otherDeductions).toEqual({ "Loan Recovery": 2000, "Insurance Premium": 499.5, Canteen: 100 });
    expect(after.netSalary).toBe(Math.round((before.netSalary - 2599.5) * 100) / 100);
    expect(after.totalDeductions).toBe(Math.round((before.totalDeductions + 2599.5) * 100) / 100);
    for (const key of ["grossSalary", "pf", "esi", "tds", "professionalTax"] as const) expect(after[key]).toBe(before[key]);
  });

  it("does not take again what payroll works out itself", () => {
    const days = presentExcept({});
    const result = pay(days, { components: salary(["PF", "Provident Fund", "3600"], ["esi", "ESI", "225"], ["TDS", "Income Tax", "500"], ["PTAX", "Professional Tax", "200"]) });
    expect(result.otherDeductions).toEqual({});
    expect(result.totalDeductions).toBe(1800 + 200);
  });

  it("refuses a payslip below zero instead of saving one", () => {
    const none = june((n) => (weekday(n) ? { status: "absent" } : {})); // 8 paid days, 8,000 a month
    expect(() => pay(none, { components: salary(["LOAN", "Loan Recovery", "9000"]) })).toThrow(/more than .* pay/);
    expect(pay(none, { components: salary(["LOAN", "Loan Recovery", "500"]) }).netSalary).toBeGreaterThan(0);
  });
});

describe("4. each overtime claim uses its own rate", () => {
  it("pays 11 hours for 1 hour at double and 9 hours at the normal rate", () => {
    const hourly = 30000 / (22 * 8);
    expect(pay(june(), { overtime: [{ hours: 1, rate: 2 }, { hours: 9, rate: 1 }] }).otAmount).toBe(Math.round(hourly * 11 * 100) / 100);
  });
  it("gives the HRMS amount when every claim has the same rate, however they are split", () => {
    const whole = pay(june(), { overtime: [{ hours: 7.31, rate: 1.75 }] });
    expect(pay(june(), { overtime: [{ hours: 0.1, rate: 1.75 }, { hours: 0.2, rate: 1.75 }, { hours: 7.01, rate: 1.75 }] })).toEqual(whole);
    expect(whole.notes).toContain("full month assumed");
  });
});

describe("5. Professional Tax is the monthly slab amount, not reduced for unpaid days", () => {
  const withPt = (amount = "200.00") => [
    { component_code: "BASIC", component_name: "Basic", component_type: "earning", amount: "30000.00" },
    { component_code: "PTAX", component_name: "Professional Tax", component_type: "deduction", amount },
  ];

  it("takes the salary's PT in full in a month with unpaid days", () => {
    const days = presentExcept({ 3: { status: "absent" }, 4: { status: "absent" } });
    const result = pay(days, { components: withPt() });
    expect(result.daysWorked).toBe(28);
    expect(result.professionalTax).toBe(200);
  });

  it("takes nothing when nothing is paid that month", () => {
    // Leave without pay for the whole month: nothing is paid at all.
    const result = pay(presentExcept({}), { components: withPt(), approvedLeave: { change: 0, unpaid: 30 } });
    expect(result.grossSalary).toBe(0);
    expect(result.professionalTax).toBe(0);
  });
});

describe("PF wages under the Labour Code, a company's choice (2026-12-12)", () => {
  const line = (code: string, amount: number, codeWages?: boolean | null) => ({
    component_code: code, component_name: code, component_type: "earning", amount: amount.toFixed(2), ...(codeWages === undefined ? {} : { code_wages: codeWages }),
  });
  const rules = (wageBasis: "basic" | "code", ceilingBasic = 15000) => ({ ...DEFAULT_STATUTORY_RULES, pf: { ...DEFAULT_STATUTORY_RULES.pf, ceilingBasic, wageBasis } });
  const month = presentExcept({});
  const run = (components: ReturnType<typeof line>[], basis: "basic" | "code", ceiling?: number) =>
    pay(month, { components, statutory: rules(basis, ceiling) });

  it("keeps HRMS's PF on basic unless the company chooses the Labour Code", () => {
    const salary = [line("BASIC", 10000), line("HRA", 4000), line("SPECIAL", 6000)];
    expect(pay(month, { components: salary })).toMatchObject({ pf: 1200, employerPf: 1200 });
    expect(run(salary, "basic")).toMatchObject({ pf: 1200, employerPf: 1200 });
  });

  it("counts everything but the excluded allowances as wages, up to the ceiling", () => {
    // Basic and Special are wages (16,000), HRA is excluded; capped at 15,000.
    expect(run([line("BASIC", 10000), line("HRA", 4000), line("SPECIAL", 6000)], "code")).toMatchObject({ pf: 1800, employerPf: 1800 });
    expect(run([line("BASIC", 8000), line("HRA", 2000), line("SPECIAL", 2000)], "code")).toMatchObject({ pf: 1200 });
    // A higher ceiling, as from September 2026, if the company sets it.
    expect(run([line("BASIC", 20000), line("SPECIAL", 10000)], "code", 25000)).toMatchObject({ pf: 3000, employerPf: 3000 });
  });

  it("adds back what the exclusions have over half of the pay", () => {
    // 20,000 in all; HRA and conveyance 15,000 are 5,000 over half, so wages are 5,000 + 5,000.
    const salary = [line("BASIC", 5000), line("HRA", 10000), line("CONVEYANCE", 5000)];
    expect(run(salary, "basic")).toMatchObject({ pf: 600 });
    expect(run(salary, "code")).toMatchObject({ pf: 1200, employerPf: 1200 });
  });

  it("follows how HR marked a component", () => {
    // Special marked as excluded: exclusions are exactly half, so nothing is added back.
    expect(run([line("BASIC", 10000), line("HRA", 4000), line("SPECIAL", 6000, false)], "code")).toMatchObject({ pf: 1200 });
    // HRA marked as wages.
    expect(run([line("BASIC", 6000), line("HRA", 4000, true)], "code")).toMatchObject({ pf: 1200 });
    // Basic is always wages.
    expect(run([line("BASIC", 6000, false)], "code")).toMatchObject({ pf: 720 });
  });

  it("saves the wage PF was worked out on, for the PF register", () => {
    expect(run([line("BASIC", 20000), line("HRA", 4000)], "basic").pfWages).toBe(15000); // capped
    expect(run([line("BASIC", 8000), line("HRA", 2000), line("SPECIAL", 2000)], "basic").pfWages).toBe(8000);
    expect(run([line("BASIC", 8000), line("HRA", 2000), line("SPECIAL", 2000)], "code").pfWages).toBe(10000);
    expect(pay(month, { components: [line("BASIC", 8000)], statutory: { ...DEFAULT_STATUTORY_RULES, pf: { ...DEFAULT_STATUTORY_RULES.pf, enabled: false } } }).pfWages).toBe(0);
  });

  it("pays PF on the days paid, and leaves ESI as it was", () => {
    const salary = [line("BASIC", 6000), line("HRA", 2400), line("SPECIAL", 3600)];
    const half = presentExcept(Object.fromEntries([1, 2, 3, 4, 5, 8, 9, 10, 11, 12, 15].map((d) => [d, { status: "absent" as const }])));
    const code = pay(half, { components: salary, statutory: rules("code") });
    const basic = pay(half, { components: salary, statutory: rules("basic") });
    expect(code.daysWorked).toBe(19);
    expect(code.pf).toBe(Math.round((6000 + 3600) * 19 / 30 * 0.12 * 100) / 100);
    expect(code.esi).toBe(basic.esi);
    expect(code.employerEsi).toBe(basic.employerEsi);
  });
});

describe("commission-based pay (2026-12-14)", () => {
  const smallBasic = [{ component_code: "BASIC", component_name: "Basic", component_type: "earning", amount: "5000.00" }];
  const incentive = (amount: number, treatment = { incomeTax: true, pf: false, esi: true, professionalTax: true }) => ({
    ...NO_VARIABLE_PAYMENTS, total: amount, incomeTax: treatment.incomeTax ? amount : 0, esi: treatment.esi ? amount : 0,
    professionalTax: treatment.professionalTax ? amount : 0, pf: treatment.pf ? amount : 0, lines: { "Sales incentive": amount },
    remuneration: treatment.pf ? 0 : amount, incentive: amount,
  });

  it("tops up to the minimum wage when fixed pay and commission fall short", () => {
    const slip = pay(presentExcept({}), { components: smallBasic, minimumWage: 12000, variable: incentive(3000) });
    expect(slip.allowances["Minimum wage top-up"]).toBe(4000);
    expect(slip.grossSalary).toBe(12000);
    // PF and ESI count the top-up (basic basis: basic plus top-up).
    expect(slip.pfWages).toBe(9000);
    expect(slip.esi).toBe(Math.round((5000 + 3000 + 4000) * 0.0075 * 100) / 100);
  });

  it("pays no top-up when earnings reach the minimum, and pro-rates it by paid days", () => {
    expect(pay(presentExcept({}), { components: smallBasic, minimumWage: 12000, variable: incentive(9000) }).allowances["Minimum wage top-up"]).toBeUndefined();
    // 3 unpaid days of 30: the floor is 10,800, basic 4,500, so the top-up is 6,300.
    const slip = pay(presentExcept({ 3: { status: null, unpaidLeave: 1 }, 4: { status: null, unpaidLeave: 1 }, 5: { status: null, unpaidLeave: 1 } }), { components: smallBasic, minimumWage: 12000 });
    expect(slip.daysWorked).toBe(27);
    expect(slip.allowances["Minimum wage top-up"]).toBe(6300);
  });

  it("counts commission ticked for PF toward the minimum too", () => {
    const slip = pay(presentExcept({}), { components: smallBasic, minimumWage: 12000, variable: incentive(3000, { incomeTax: true, pf: true, esi: true, professionalTax: true }) });
    expect(slip.allowances["Minimum wage top-up"]).toBe(4000);
  });

  it("leaves salaried people exactly as before", () => {
    const before = pay(presentExcept({}));
    expect(pay(presentExcept({}), { minimumWage: null })).toEqual(before);
    expect(before.allowances["Minimum wage top-up"]).toBeUndefined();
  });

  it("under the Code, adds back commission beyond half of total pay to PF wages", () => {
    const code = { ...DEFAULT_STATUTORY_RULES, pf: { ...DEFAULT_STATUTORY_RULES.pf, wageBasis: "code" as const } };
    // Basic 5,000 and commission 15,000: excluded 15,000 of 20,000, so 5,000 over half is wages.
    const slip = pay(presentExcept({}), { components: smallBasic, statutory: code, variable: incentive(15000) });
    expect(slip.pfWages).toBe(10000);
    // The basic basis ignores the commission.
    expect(pay(presentExcept({}), { components: smallBasic, variable: incentive(15000) }).pfWages).toBe(5000);
    // Ticked for PF: counted once, as PF wages, not again in the 50% rule.
    expect(pay(presentExcept({}), { components: smallBasic, statutory: code, variable: incentive(15000, { incomeTax: true, pf: true, esi: true, professionalTax: true }) }).pfWages).toBe(15000);
  });
});

describe("tax on one-off pay: at once or spread (2026-12-14)", () => {
  // ₹1.5 lakh a month, so tax applies; a ₹2 lakh incentive in June (10 months left in the year).
  const salary = [{ component_code: "BASIC", component_name: "Basic", component_type: "earning", amount: "150000.00" }];
  const bonus = { ...NO_VARIABLE_PAYMENTS, total: 200000, incomeTax: 200000, lines: { "Sales incentive": 200000 }, incentive: 200000 };
  const base = pay(presentExcept({}), { components: salary });
  const atOnce = pay(presentExcept({}), { components: salary, variable: bonus, oneOffTax: { mode: "at_once", monthsLeft: 10, history: { taxable: 0, taken: 0 } } });
  const extra = Math.round((atOnce.tds - base.tds) * 100) / 100;

  it("takes it all in the month paid by default, exactly as before, and records what it took", () => {
    expect(extra).toBeGreaterThan(0);
    const before = pay(presentExcept({}), { components: salary, variable: bonus });
    expect(atOnce.tds).toBe(before.tds);
    expect(atOnce.oneOffTax).toEqual({ taxable: 200000, taken: extra });
    expect(before).not.toHaveProperty("oneOffTax");
  });

  it("spreads it over the months left in the financial year", () => {
    const spread = pay(presentExcept({}), { components: salary, variable: bonus, oneOffTax: { mode: "spread", monthsLeft: 10, history: { taxable: 0, taken: 0 } } });
    expect(spread.tds).toBe(Math.round((base.tds + extra / 10) * 100) / 100);
    expect(spread.oneOffTax!.taken).toBe(Math.round((extra / 10) * 100) / 100);
  });

  it("keeps taking the rest in later months with no one-off pay, and finishes by March", () => {
    // July: 9 months left, one tenth already taken.
    const july = pay(presentExcept({}), { components: salary, oneOffTax: { mode: "spread", monthsLeft: 9, history: { taxable: 200000, taken: extra / 10 } } });
    expect(july.tds).toBe(Math.round((base.tds + (extra - extra / 10) / 9) * 100) / 100);
    // March: whatever is left.
    const march = pay(presentExcept({}), { components: salary, oneOffTax: { mode: "spread", monthsLeft: 1, history: { taxable: 200000, taken: extra - 500 } } });
    expect(march.tds).toBe(Math.round((base.tds + 500) * 100) / 100);
  });

  it("never gives tax back when more was taken earlier, for example before a switch", () => {
    const after = pay(presentExcept({}), { components: salary, oneOffTax: { mode: "spread", monthsLeft: 5, history: { taxable: 200000, taken: extra + 1000 } } });
    expect(after.tds).toBe(base.tds);
  });
});
