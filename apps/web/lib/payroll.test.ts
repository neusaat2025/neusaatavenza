import { describe, expect, it } from "vitest";
import { lastMonth, looksBuiltIn, money } from "./payroll";

describe("deductions that would be taken twice", () => {
  it("warns about a code that looks like PF, ESI, professional tax or TDS", () => {
    expect(["EPF", "VPF", "PF_EMPLOYEE", "ESIC", "ESI-2", "PT", "PROF_TAX", "PROFESSIONAL-TAX", "TDS_2026", "INCOME_TAX", "IT"].map((c) => looksBuiltIn(c, "deduction")))
      .toEqual(["PF", "PF", "PF", "ESI", "ESI", "PTAX", "PTAX", "PTAX", "TDS", "TDS", "TDS"]);
  });

  it("says nothing for the four codes payroll knows, for other words, or for earnings", () => {
    for (const code of ["PF", "esi", "PTAX", "TDS", "LOAN", "UPFRONT", "PFX", "INSURANCE", "CANTEEN"]) expect(looksBuiltIn(code, "deduction"), code).toBeNull();
    expect(looksBuiltIn("EPF", "earning")).toBeNull();
    expect(looksBuiltIn("EMP_PF", "employer_contribution")).toBeNull();
  });
});

describe("display", () => {
  it("shows rupees and paise in the Indian way", () => {
    expect(money(123456.5)).toBe("₹1,23,456.50");
    expect(money(0)).toBe("₹0.00");
  });

  it("defaults to the month that has just ended, across the new year", () => {
    expect(lastMonth(new Date(2027, 0, 15))).toEqual({ month: 12, year: 2026 });
    expect(lastMonth(new Date(2026, 11, 2))).toEqual({ month: 11, year: 2026 });
  });
});
