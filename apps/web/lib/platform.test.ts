import { describe, expect, it } from "vitest";
import { BADGE_LABEL, BADGE_TONE, fmtDate, previewEstimate, rupees } from "./platform";

// The same cases as apps/api/src/services/platform/billing.test.ts: the preview
// shown while editing seats must match the server's authoritative estimate.
const base = { activeUsers: 0, warehouseUsers: 0, minBillableUsers: 5, freeWarehouseUsers: 1, rate: 349 };

describe("previewEstimate", () => {
  it("bills the minimum when usage is below it", () => {
    expect(previewEstimate({ ...base, activeUsers: 3 })).toMatchObject({ billableUsers: 5, atMinimum: true, subtotal: 1745, gst: 314.1, total: 2059.1 });
  });
  it("bills actual usage above the minimum", () => {
    expect(previewEstimate({ ...base, activeUsers: 50, rate: 199 })).toMatchObject({ billableUsers: 50, subtotal: 9950, total: 11741 });
  });
  it("does not bill the free warehouse seat, and caps the allowance", () => {
    expect(previewEstimate({ ...base, activeUsers: 10, warehouseUsers: 1 })).toMatchObject({ freeUsers: 1, billableUsers: 9 });
    expect(previewEstimate({ ...base, activeUsers: 10, warehouseUsers: 4, freeWarehouseUsers: 2 }).freeUsers).toBe(2);
  });
  it("rounds to two decimals", () => {
    expect(previewEstimate({ ...base, activeUsers: 7, rate: 33.33 })).toMatchObject({ subtotal: 233.31, gst: 42, total: 275.31 });
  });
});

describe("formatting and labels", () => {
  it("formats rupees with Indian grouping and only shows paise when present", () => {
    expect(rupees(1745)).toBe("₹1,745");
    expect(rupees(2059.1)).toBe("₹2,059.10");
    expect(rupees(1234567)).toBe("₹12,34,567");
  });
  it("shows a dash for a missing date", () => {
    expect(fmtDate(null)).toBe("—");
    expect(fmtDate("2026-11-30T00:00:00Z")).toMatch(/2026/);
  });
  it("labels every feature badge", () => {
    for (const k of ["in_plan", "added", "trial", "removed", "not_in_plan"] as const) {
      expect(BADGE_LABEL[k]).toBeTruthy();
      expect(BADGE_TONE[k]).toBeTruthy();
    }
  });
});
