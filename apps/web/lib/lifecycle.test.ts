import { describe, expect, it } from "vitest";
import { STAGES, breakdownText, breakdownTotal, nextStage, parseBreakdown } from "./lifecycle";

describe("offers, onboarding and exits display", () => {
  it("reads an offer's breakdown a line a component, and says which line is wrong", () => {
    expect(parseBreakdown("Basic: 2,10,000\nHRA = ₹84000.50\n\n")).toEqual({ value: { Basic: 210000, HRA: 84000.5 } });
    expect(parseBreakdown("Basic 210000")).toEqual({ error: "Write each line as \"Component: amount\": Basic 210000" });
    expect(parseBreakdown("")).toEqual({ value: {} });
    const b = { Basic: 210000, HRA: 84000.5 };
    expect(parseBreakdown(breakdownText(b))).toEqual({ value: b });
    expect(breakdownTotal(b)).toBe(294000.5);
  });

  it("keeps HRMS's six onboarding stages, moving one at a time", () => {
    expect(STAGES).toEqual(["offer_sent", "offer_accepted", "documents", "verification", "orientation", "complete"]);
    expect([nextStage("offer_sent"), nextStage("orientation"), nextStage("complete")]).toEqual(["offer_accepted", "complete", null]);
  });
});
