import { describe, expect, it } from "vitest";
import { needsPayBasisReason, PAY_BASIS_OPTIONS } from "./hr";
import { financialQuarter } from "./payroll";

describe("commission agents on the web", () => {
  it("finds the financial year and quarter, April first", () => {
    expect(financialQuarter("2026-12-14")).toEqual({ year: 2026, quarter: 3 });
    expect(financialQuarter("2027-03-31")).toEqual({ year: 2026, quarter: 4 });
    expect(financialQuarter("2026-04-01")).toEqual({ year: 2026, quarter: 1 });
    expect(financialQuarter("2026-09-30")).toEqual({ year: 2026, quarter: 2 });
  });

  it("asks for a reason only when someone becomes, or stops being, an agent", () => {
    expect(needsPayBasisReason("salaried", "agent")).toBe(true);
    expect(needsPayBasisReason("agent", "commission")).toBe(true);
    expect(needsPayBasisReason("salaried", "commission")).toBe(false);
    expect(needsPayBasisReason("agent", "agent")).toBe(false);
    expect(PAY_BASIS_OPTIONS.map((o) => o.value)).toEqual(["salaried", "commission", "agent"]);
  });
});
