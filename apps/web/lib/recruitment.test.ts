import { describe, expect, it } from "vitest";
import { APPLICATION_STATUSES, JOB_NEXT, canCancelJob, experienceText, salaryText, splitList } from "./recruitment";

describe("recruitment display", () => {
  it("offers only the job steps the server allows", () => {
    expect(JOB_NEXT).toEqual({ draft: ["open"], open: ["on_hold", "closed"], on_hold: ["open", "closed"], closed: [], cancelled: [] });
    expect(["draft", "open", "on_hold", "closed", "cancelled"].map((s) => canCancelJob(s as never))).toEqual([true, true, true, false, false]);
  });

  it("keeps HRMS's nine application statuses", () => {
    expect([...APPLICATION_STATUSES].sort()).toEqual(["applied", "hired", "interview", "offered", "rejected", "screening", "selected", "shortlisted", "withdrawn"]);
  });

  it("says experience and salary the way the careers page shows them", () => {
    expect([experienceText(0, null), experienceText(3, null), experienceText(2, 5), experienceText(1, 1)]).toEqual(["Freshers welcome", "3+ years", "2–5 years", "1 year"]);
    expect(salaryText(300000, 450000)).toBe("₹3 L – ₹4.5 L a year");
    expect(salaryText(null, null)).toBeNull();
    expect(salaryText(250000, null)).toBe("From ₹2.5 L a year");
    expect(salaryText(null, 90000)).toBe("Up to ₹90 K a year");
  });

  it("turns typed lists into what the server keeps", () => {
    expect(splitList("Selling, Pharma\nSelling,, ", 30)).toEqual(["Selling", "Pharma"]);
    expect(splitList("B.Pharm, 2021\nM.Pharm, 2023", 10, true)).toEqual(["B.Pharm, 2021", "M.Pharm, 2023"]);
    expect(splitList("a,b,c", 2)).toEqual(["a", "b"]);
  });
});
