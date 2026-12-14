import { describe, expect, it } from "vitest";
import {
  NO_TREATMENT, choosePayMonth, correctionPlan, holdReason, lineFingerprint, periodOf, rateOn, variableFromLines,
} from "./pay-lines.js";

const rates = [
  { gradeId: "g1", ratePerKm: 3, dailyAllowance: 200, effectiveFrom: "2026-01-01", effectiveTo: "2026-11-30" },
  { gradeId: "g1", ratePerKm: 3.5, dailyAllowance: 250, effectiveFrom: "2026-12-01", effectiveTo: null },
  { gradeId: "g2", ratePerKm: 4.5, dailyAllowance: 350, effectiveFrom: "2026-06-01", effectiveTo: null },
];

describe("rate on the day, by grade", () => {
  it("uses the rate in force on that date", () => {
    expect(rateOn(rates, "g1", "2026-11-30")).toMatchObject({ ratePerKm: 3, dailyAllowance: 200 });
    expect(rateOn(rates, "g1", "2026-12-01")).toMatchObject({ ratePerKm: 3.5, dailyAllowance: 250 });
  });
  it("has none before the first rate, for another grade, or with no grade", () => {
    expect(rateOn(rates, "g2", "2026-05-31")).toBeNull();
    expect(rateOn(rates, "g3", "2026-12-01")).toBeNull();
    expect(rateOn(rates, null, "2026-12-01")).toBeNull();
  });
});

describe("pay period of a date", () => {
  it("is the calendar month without a custom cycle", () => {
    expect(periodOf("2026-12-28", null)).toEqual({ month: 12, year: 2026 });
  });
  it("moves to the next month after the cut-off", () => {
    expect(periodOf("2026-12-26", { enabled: true, cutoffDay: 25 })).toEqual({ month: 1, year: 2027 });
    expect(periodOf("2026-12-25", { enabled: true, cutoffDay: 25 })).toEqual({ month: 12, year: 2026 });
  });
});

describe("which payroll month pays an approval", () => {
  const base = { cycle: null, offsetDays: 0, payrolls: [] as { month: number; year: number; status: string }[] };
  it("is this month while it is open", () => {
    expect(choosePayMonth({ ...base, today: "2026-12-12", approvedOn: "2026-12-12" })).toEqual({ month: 12, year: 2026 });
  });
  it("keeps a month open for the inclusion days after it ends, for approvals made in it (released later)", () => {
    expect(choosePayMonth({ ...base, offsetDays: 5, today: "2027-01-03", approvedOn: "2026-12-30" })).toEqual({ month: 12, year: 2026 });
    expect(choosePayMonth({ ...base, offsetDays: 5, today: "2027-01-06", approvedOn: "2026-12-30" })).toEqual({ month: 1, year: 2027 });
  });
  it("never puts an approval into a month that ended before it (HRMS)", () => {
    expect(choosePayMonth({ ...base, offsetDays: 5, today: "2027-01-03", approvedOn: "2027-01-03" })).toEqual({ month: 1, year: 2027 });
  });
  it("closes the month early with negative inclusion days", () => {
    expect(choosePayMonth({ ...base, offsetDays: -3, today: "2026-12-29", approvedOn: "2026-12-29" })).toEqual({ month: 1, year: 2027 });
  });
  it("still goes into a generated (draft) payslip", () => {
    expect(choosePayMonth({ ...base, today: "2026-12-12", approvedOn: "2026-12-12", payrolls: [{ month: 12, year: 2026, status: "generated" }] }))
      .toEqual({ month: 12, year: 2026 });
  });
  it("skips months that are reviewed, approved or paid", () => {
    for (const status of ["reviewed", "processed", "paid"]) {
      expect(choosePayMonth({ ...base, today: "2026-12-12", approvedOn: "2026-12-12", payrolls: [{ month: 12, year: 2026, status }] }))
        .toEqual({ month: 1, year: 2027 });
    }
  });
});

describe("why a payment is held", () => {
  const ok = { componentId: "c1", componentActive: true, componentVariable: true, outsidePayroll: false, confirmed: true, treatment: NO_TREATMENT };
  it("pays a confirmed mapping to an active variable component", () => {
    expect(holdReason(ok)).toBeNull();
  });
  it("holds with no mapping, unconfirmed, inactive or non-variable components", () => {
    expect(holdReason(null)).toBe("mapping_required");
    expect(holdReason({ ...ok, confirmed: false })).toBe("treatment_not_confirmed");
    expect(holdReason({ ...ok, componentId: null })).toBe("mapping_required");
    expect(holdReason({ ...ok, componentId: null, confirmed: false })).toBe("mapping_required");
    expect(holdReason({ ...ok, componentActive: false })).toBe("component_inactive");
    expect(holdReason({ ...ok, componentVariable: false })).toBe("component_not_variable");
    expect(holdReason({ ...ok, treatment: { incomeTax: true } })).toBe("treatment_not_confirmed");
  });
  it("needs no component when paid outside payroll", () => {
    expect(holdReason({ ...ok, componentId: null, outsidePayroll: true })).toBeNull();
  });
});

describe("one-off payments for the payslip", () => {
  it("adds lines by component and totals each treatment", () => {
    const v = variableFromLines([
      { componentName: "Travel reimbursement (km)", amount: 1200, treatment: NO_TREATMENT },
      { componentName: "Travel reimbursement (km)", amount: 300.5, treatment: NO_TREATMENT },
      { componentName: "Daily allowance", amount: 2500, treatment: { incomeTax: true, pf: false, esi: true, professionalTax: true } },
    ], 4000);
    expect(v).toEqual({
      total: 4000.5, incomeTax: 2500, taxableYearToDate: 4000, pf: 0, esi: 2500, professionalTax: 2500,
      lines: { "Travel reimbursement (km)": 1500.5, "Daily allowance": 2500 }, remuneration: 0, incentive: 0,
    });
  });
  it("counts incentive not ticked for PF as remuneration, and reimbursements never", () => {
    const pay = { incomeTax: true, pf: false, esi: true, professionalTax: true };
    const v = variableFromLines([
      { componentName: "Sales incentive", amount: 6000, treatment: pay, mapping: "incentive:monthly" },
      { componentName: "Sales incentive", amount: 1000, treatment: { ...pay, pf: true }, mapping: "incentive:periodic" },
      { componentName: "Travel reimbursement (km)", amount: 800, treatment: NO_TREATMENT, mapping: "mileage" },
    ], 0);
    expect(v.remuneration).toBe(6000);
    expect(v.incentive).toBe(7000);
    expect(v.pf).toBe(1000);
    expect(v.lines["Sales incentive"]).toBe(7000);
  });
  it("is nothing with no lines", () => {
    expect(variableFromLines([], 0)).toEqual({ total: 0, incomeTax: 0, taxableYearToDate: 0, pf: 0, esi: 0, professionalTax: 0, lines: {}, remuneration: 0, incentive: 0 });
  });
});

describe("fingerprint of the lines on a payslip", () => {
  it("does not depend on order and changes with an amount", () => {
    const a = { id: "a", revision: 1, amount: 100 }, b = { id: "b", revision: 2, amount: 50 };
    expect(lineFingerprint([a, b])).toBe(lineFingerprint([b, a]));
    expect(lineFingerprint([a, { ...b, amount: 51 }])).not.toBe(lineFingerprint([a, b]));
  });
});

describe("a corrected claim", () => {
  it("replaces lines not yet in a locked payslip", () => {
    const plan = correctionPlan(
      [{ id: "l1", mapping: "mileage", amount: 1000, locked: false }, { id: "l2", mapping: "daily_allowance", amount: 500, locked: false }],
      { mileage: 1200, daily_allowance: 500 },
    );
    expect(plan).toEqual({ voidIds: ["l1", "l2"], amounts: { mileage: 1200, daily_allowance: 500 } });
  });
  it("pays only the difference of what a locked payslip already holds", () => {
    const plan = correctionPlan(
      [{ id: "l1", mapping: "mileage", amount: 1000, locked: true }, { id: "l2", mapping: "expense:meals", amount: 400, locked: true }],
      { mileage: 900 },
    );
    expect(plan).toEqual({ voidIds: [], amounts: { mileage: -100, "expense:meals": -400 } });
  });
  it("leaves out mappings with no change", () => {
    expect(correctionPlan([{ id: "l1", mapping: "mileage", amount: 1000, locked: true }], { mileage: 1000 })).toEqual({ voidIds: [], amounts: {} });
  });
});
