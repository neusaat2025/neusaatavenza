import { describe, expect, it } from "vitest";
import { amountsByMapping, builtinPeriodsFor, priceBuiltinClaim } from "./travel-claim-builtin.js";

const confirmed = (componentName: string) => ({ componentId: "c1", componentName, treatment: { incomeTax: false, pf: false, esi: false, professionalTax: false }, ok: true });
const mappings = {
  mileage: confirmed("Travel reimbursement (km)"),
  daily_allowance: confirmed("Daily allowance"),
  "expense:meals": confirmed("Expense reimbursement"),
};
const rates = [
  { gradeId: "g1", ratePerKm: 3, dailyAllowance: 200, effectiveFrom: "2026-01-01", effectiveTo: "2026-12-09" },
  { gradeId: "g1", ratePerKm: 3.5, dailyAllowance: 250, effectiveFrom: "2026-12-10", effectiveTo: null },
];
const lines = [
  { id: "day:2026-12-09", date: "2026-12-09", kind: "mileage" as const, metres: 42_350, evidenceHash: "a".repeat(64) },
  { id: "day:2026-12-10", date: "2026-12-10", kind: "mileage" as const, metres: 10_000, evidenceHash: "b".repeat(64) },
  { id: "x1", date: "2026-12-10", kind: "additional_mileage" as const, metres: 5_000, comment: "Hospital detour, road closed" },
  { id: "e1", date: "2026-12-11", kind: "expense" as const, category: "meals" as const, amount: "450.00", comment: "Lunch with the stockist" },
];

describe("pricing a travel claim on the built-in payroll", () => {
  it("prices km by the grade rate on each day, adds the daily allowance per field day, and expenses as claimed", () => {
    const q = priceBuiltinClaim({ gradeId: "g1", rates, mappings, lines, periodHash: "p".repeat(64), requestHash: "r".repeat(64), employeeId: "u1", periodId: "builtin-2026-12" });
    expect(q.lines.map((l) => [l.id, l.amount, l.ratePerKm, l.mapping])).toEqual([
      ["day:2026-12-09", "127.05", "3.0000", "mileage"], // 42.35 km x 3
      ["day:2026-12-10", "35.00", "3.5000", "mileage"],
      ["x1", "17.50", "3.5000", "mileage"],
      ["e1", "450.00", null, "expense:meals"],
      ["da:2026-12-09", "200.00", null, "daily_allowance"],
      ["da:2026-12-10", "250.00", null, "daily_allowance"],
    ]);
    expect(q.totalAmount).toBe("1079.55");
    expect(q.blockers).toEqual([]);
    expect(q.submissionEnabled).toBe(true);
    expect(q.quoteHash).toMatch(/^[a-f0-9]{64}$/);
  });
  it("cannot be submitted without a grade, a rate on the day, or a confirmed mapping", () => {
    expect(priceBuiltinClaim({ gradeId: null, rates, mappings, lines: lines.slice(0, 1), periodHash: "p".repeat(64), requestHash: "r".repeat(64), employeeId: "u1", periodId: "x" }).blockers)
      .toEqual([{ lineId: null, code: "grade_required" }]);
    expect(priceBuiltinClaim({ gradeId: "g1", rates: rates.slice(1), mappings, lines: lines.slice(0, 1), periodHash: "p".repeat(64), requestHash: "r".repeat(64), employeeId: "u1", periodId: "x" }).blockers)
      .toEqual([{ lineId: "day:2026-12-09", code: "rate_missing" }]);
    expect(priceBuiltinClaim({ gradeId: "g1", rates, mappings: { ...mappings, "expense:meals": { ...mappings["expense:meals"], ok: false } }, lines: lines.slice(3), periodHash: "p".repeat(64), requestHash: "r".repeat(64), employeeId: "u1", periodId: "x" }).blockers)
      .toEqual([{ lineId: "e1", code: "component_mapping_required" }]);
  });
  it("leaves out a daily allowance of nothing", () => {
    const q = priceBuiltinClaim({ gradeId: "g1", rates: [{ ...rates[1]!, effectiveFrom: "2026-01-01", dailyAllowance: 0 }], mappings, lines: lines.slice(0, 1), periodHash: "p".repeat(64), requestHash: "r".repeat(64), employeeId: "u1", periodId: "x" });
    expect(q.lines.map((l) => l.id)).toEqual(["day:2026-12-09"]);
  });
});

describe("claim periods on the built-in payroll", () => {
  it("are this pay month and the two before it, newest first", () => {
    const periods = builtinPeriodsFor({ today: "2026-12-12", cycle: null, timezone: "Asia/Kolkata" });
    expect(periods.map((p) => [p.id, p.start, p.end])).toEqual([
      ["builtin-2026-12", "2026-12-01", "2026-12-31"],
      ["builtin-2026-11", "2026-11-01", "2026-11-30"],
      ["builtin-2026-10", "2026-10-01", "2026-10-31"],
    ]);
  });
  it("follow a custom cycle's cut-off", () => {
    const [p] = builtinPeriodsFor({ today: "2026-12-26", cycle: { enabled: true, cutoffDay: 25 }, timezone: "Asia/Kolkata" });
    expect([p!.id, p!.start, p!.end]).toEqual(["builtin-2027-01", "2026-12-26", "2027-01-25"]);
  });
});

describe("route fares on the built-in payroll", () => {
  const fare = (date: string) => ({ id: `route:${date}`, date, kind: "route_fare" as const, amount: "400.00", routeId: "r", routeName: "Chengalpattu", fareId: "f", calls: 2, evidenceHash: "c".repeat(64) });
  const price = (over: object) => priceBuiltinClaim({ gradeId: "g1", rates, mappings, lines: [fare("2026-12-09"), lines[1]!], periodHash: "p".repeat(64), requestHash: "r".repeat(64), employeeId: "u1", periodId: "x", ...over });
  it("pays the fare under the km mapping and keeps each field day's allowance", () => {
    const q = price({});
    expect(q.lines.map((l) => [l.id, l.amount, l.ratePerKm, l.mapping])).toEqual([
      ["route:2026-12-09", "400.00", null, "mileage"],
      ["day:2026-12-10", "35.00", "3.5000", "mileage"],
      ["da:2026-12-09", "200.00", null, "daily_allowance"],
      ["da:2026-12-10", "250.00", null, "daily_allowance"],
    ]);
    expect(amountsByMapping(q)).toEqual({ mileage: 435, daily_allowance: 450 });
    expect(q.blockers).toEqual([]);
  });
  it("needs no grade or km rate when every day is a route fare", () => {
    const only = { lines: [fare("2026-12-09")] };
    expect(price({ ...only, gradeId: null })).toMatchObject({ blockers: [], totalAmount: "400.00" });
    expect(price({ ...only, rates: [] })).toMatchObject({ blockers: [], totalAmount: "400.00" });
    expect(price({ gradeId: null }).blockers).toEqual([{ lineId: null, code: "grade_required" }]);
  });
  it("is still held until the km mapping is confirmed", () => {
    expect(price({ lines: [fare("2026-12-09")], mappings: { ...mappings, mileage: { ...mappings.mileage, ok: false } } }).blockers).toEqual([{ lineId: "route:2026-12-09", code: "component_mapping_required" }]);
  });
});
