import { describe, expect, it } from "vitest";
import { TYPE_LABEL, STAFF_TYPE_OPTIONS, changedFields } from "./hr";
import { sourceText } from "./wages";

describe("wage register display", () => {
  it("says where the days came from, without the short-day count", () => {
    expect(sourceText({ biometric: 12, manual: 3.5, under_min_hours: 2 })).toBe("Device 12 · Entered by HR 3.5");
    expect(sourceText({ under_min_hours: 1 })).toBe("");
  });
});

describe("wage workers in the employee forms", () => {
  it("are never offered as a type for somebody who signs in", () => {
    expect(STAFF_TYPE_OPTIONS.map((o) => o.value)).not.toContain("wage");
    expect(TYPE_LABEL.wage).toBe("Wage worker");
  });

  it("send the daily rate as a number, and never send it blank", () => {
    expect(changedFields({ dailyWageRate: "750" }, { dailyWageRate: "800.5" })).toEqual({ dailyWageRate: 800.5 });
    expect(changedFields({ dailyWageRate: "750" }, { dailyWageRate: "" })).toEqual({});
  });
});
