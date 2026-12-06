import { describe, expect, it } from "vitest";
import { quarterHours } from "./attendance";
import { checkedText, duration } from "./fieldAttendance";
import { hrmsDelivery } from "./travelAttendance";

describe("field attendance text", () => {
  it("says what a check did", () => {
    expect(checkedText({ checked: 0, failed: 0, more: false })).toMatch(/no field days/);
    expect(checkedText({ checked: 1, failed: 0, more: false })).toBe("1 day checked");
    expect(checkedText({ checked: 100, failed: 2, more: true })).toBe("100 days checked, 2 could not be checked and will be tried again. There are more, so check again to continue");
  });

  it("shows time as hours and minutes", () => {
    expect(duration(0)).toBe("0 h 0 min");
    expect(duration(385)).toBe("6 h 25 min");
  });

  it("never mentions a separate HRMS for days that are counted here", () => {
    const day = { attendancePolicyVersion: 1, attendanceNative: true, reasons: [], attendanceStatus: "eligible", attendanceReview: null };
    for (const attendanceState of ["counted", "hr_review", "other_record", "waiting_dcr", "compliance_hold", "hrms_calendar", "requirements_not_met"]) {
      expect(hrmsDelivery({ ...day, attendanceState }).text).not.toMatch(/HRMS/);
    }
    expect(hrmsDelivery({ ...day, attendanceState: "counted" })).toEqual({ sent: true, text: "This day is in your attendance." });
  });
});

describe("quarterHours", () => {
  it("rounds down to the quarter hours a claim accepts", () => {
    expect([10.67, 9.18, 8, 8.75, 0.6].map(quarterHours)).toEqual([10.5, 9, 8, 8.75, 0.5]);
  });

  it("never goes below the smallest claim", () => {
    expect(quarterHours(0.1)).toBe(0.5);
  });
});
