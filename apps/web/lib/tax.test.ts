import { describe, expect, it } from "vitest";
import { declaredLines, formSections, type Regime } from "./tax";

const regime = (sections: Regime["deductionSections"]) => ({ deductionSections: sections }) as Regime;

describe("the declaration form, as HRMS builds it", () => {
  it("puts known sections in their columns and the rest in other deductions", () => {
    const s = formSections(regime([
      { sectionCode: "80C", sectionName: "Section 80C", maxLimit: 150000, description: "PPF", isActive: true },
      { sectionCode: "24B", sectionName: "Home loan", maxLimit: 200000, description: null, isActive: true },
      { sectionCode: "NPS_EMPLOYER", sectionName: "Employer NPS", maxLimit: null, description: null, isActive: true },
      { sectionCode: "80G", sectionName: "Donations", maxLimit: null, description: null, isActive: false },
    ]));
    expect(s.map((x) => [x.code, x.column, x.max])).toEqual([["80C", "section80c", 150000], ["24B", "homeLoanInterest", 200000], ["NPS_EMPLOYER", null, null]]);
  });

  it("lists what was declared, leaving out zeroes", () => {
    const zero = { section80c: 0, section80d: 0, section80e: 0, section80g: 0, section80tta: 0, hraExemption: 0, ltaClaimed: 0, homeLoanInterest: 0, homeLoanPrincipal: 0, npsContribution: 0 };
    expect(declaredLines({ ...zero, section80c: 150000, otherDeductions: { other: 5000, NPS_EMPLOYER: 0 } })).toEqual([["Section 80C", 150000], ["other", 5000]]);
  });
});
