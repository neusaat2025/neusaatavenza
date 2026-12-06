import { describe, expect, it } from "vitest";
import { NO_HOURS_RULE, countWageDays, resolveWagePeriod, type WageDay } from "./wage-days.js";

const day = (date: string, status: string, source = "manual", workedHours: number | null = null): WageDay => ({ date, status, source, workedHours });

describe("the wage period, as HRMS resolveWagePeriod", () => {
  it("is the calendar month without a pay cycle", () => {
    expect(resolveWagePeriod(2, 2028, { enabled: false, cutoffDay: 25 })).toEqual({ periodStartIso: "2028-02-01", periodEndIso: "2028-02-29" });
    expect(resolveWagePeriod(12, 2026, { enabled: false, cutoffDay: 25 })).toEqual({ periodStartIso: "2026-12-01", periodEndIso: "2026-12-31" });
  });

  it("runs from the day after the cut-off to the cut-off, across the new year", () => {
    expect(resolveWagePeriod(1, 2027, { enabled: true, cutoffDay: 25 })).toEqual({ periodStartIso: "2026-12-26", periodEndIso: "2027-01-25" });
    expect(resolveWagePeriod(3, 2027, { enabled: true, cutoffDay: 28 })).toEqual({ periodStartIso: "2027-03-01", periodEndIso: "2027-03-28" });
  });

  it("keeps the cut-off between 1 and 28, as HRMS does", () => {
    expect(resolveWagePeriod(3, 2027, { enabled: true, cutoffDay: 31 })).toEqual(resolveWagePeriod(3, 2027, { enabled: true, cutoffDay: 28 }));
    expect(resolveWagePeriod(3, 2027, { enabled: true, cutoffDay: 0 })).toEqual(resolveWagePeriod(3, 2027, { enabled: true, cutoffDay: 1 }));
  });
});

describe("counting days by status (HRMS default)", () => {
  it("counts present as 1 and half day as 0.5, by source, and nothing else", () => {
    const rows = [
      day("2026-11-02", "present"), day("2026-11-03", "present", "biometric"), day("2026-11-04", "half_day", "biometric"),
      day("2026-11-05", "absent"), day("2026-11-06", "on_leave"), day("2026-11-07", "holiday"), day("2026-11-08", "present", "excel_upload"),
    ];
    expect(countWageDays(rows, NO_HOURS_RULE, 750)).toEqual({
      daysWorked: 3.5, dailyRate: 750, grossAmount: 2625, sourceBreakdown: { manual: 1, biometric: 1.5, excel_upload: 1 },
    });
  });

  it("pays no attendance as nothing", () => {
    expect(countWageDays([], NO_HOURS_RULE, 500)).toEqual({ daysWorked: 0, dailyRate: 500, grossAmount: 0, sourceBreakdown: {} });
  });

  it("rounds wages to paise", () => {
    expect(countWageDays([day("2026-11-02", "half_day")], NO_HOURS_RULE, 333.33).grossAmount).toBe(166.67);
  });
});

describe("counting days by hours worked (HRMS wage_attendance_rules)", () => {
  const rule = { enabled: true, fullDayMinHours: 8, halfDayMinHours: 4, belowHalfIsHalf: false };
  const rows = [
    day("2026-11-02", "present", "biometric", 9), day("2026-11-03", "present", "biometric", 8),
    day("2026-11-04", "present", "biometric", 5), day("2026-11-05", "present", "biometric", 3.5),
    day("2026-11-06", "half_day"), day("2026-11-07", "present"), day("2026-11-08", "absent", "manual", 9),
  ];

  it("counts full, half or nothing by hours, and by status when there are no hours", () => {
    expect(countWageDays(rows, rule, 600)).toEqual({
      daysWorked: 4, dailyRate: 600, grossAmount: 2400, sourceBreakdown: { biometric: 2.5, manual: 1.5, under_min_hours: 1 },
    });
  });

  it("can count a short day as half", () => {
    expect(countWageDays(rows, { ...rule, belowHalfIsHalf: true }, 600).daysWorked).toBe(4.5);
  });

  it("uses 8 and 4 hours when the settings are empty", () => {
    expect(countWageDays(rows, { ...rule, fullDayMinHours: 0, halfDayMinHours: 0 }, 600).daysWorked).toBe(4);
  });
});
