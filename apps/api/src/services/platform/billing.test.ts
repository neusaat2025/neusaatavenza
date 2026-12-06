import { describe, expect, it } from "vitest";
import { estimateMonthly } from "./billing.js";

const base = { activeUsers: 0, warehouseUsers: 0, minBillableUsers: 5, freeWarehouseUsers: 1, rate: 349 };

describe("estimateMonthly", () => {
  it("bills the minimum when usage is below it", () => {
    const e = estimateMonthly({ ...base, activeUsers: 3 });
    expect(e).toMatchObject({ billableUsers: 5, atMinimum: true, subtotal: 1745, gst: 314.1, total: 2059.1 });
  });

  it("bills actual usage above the minimum", () => {
    const e = estimateMonthly({ ...base, activeUsers: 50, rate: 199 });
    expect(e).toMatchObject({ usedBillable: 50, billableUsers: 50, atMinimum: false, subtotal: 9950 });
    expect(e.total).toBe(11741);
  });

  it("does not bill the free warehouse seat", () => {
    const e = estimateMonthly({ ...base, activeUsers: 10, warehouseUsers: 1 });
    expect(e).toMatchObject({ freeUsers: 1, usedBillable: 9, billableUsers: 9 });
  });

  it("never frees more warehouse users than the allowance", () => {
    const e = estimateMonthly({ ...base, activeUsers: 10, warehouseUsers: 4, freeWarehouseUsers: 2 });
    expect(e.freeUsers).toBe(2);
    expect(e.billableUsers).toBe(8);
  });

  it("frees nobody when there are no warehouse users or no allowance", () => {
    expect(estimateMonthly({ ...base, activeUsers: 10 }).freeUsers).toBe(0);
    expect(estimateMonthly({ ...base, activeUsers: 10, warehouseUsers: 3, freeWarehouseUsers: 0 }).freeUsers).toBe(0);
  });

  it("handles an empty tenant and a zero rate", () => {
    expect(estimateMonthly({ ...base, minBillableUsers: 0 })).toMatchObject({ billableUsers: 0, total: 0 });
    expect(estimateMonthly({ ...base, activeUsers: 8, rate: 0 }).total).toBe(0);
  });

  it("rounds money to two decimals", () => {
    const e = estimateMonthly({ ...base, activeUsers: 7, rate: 33.33 });
    expect(e.subtotal).toBe(233.31);
    expect(e.gst).toBe(42);
    expect(e.total).toBe(275.31);
  });
});
