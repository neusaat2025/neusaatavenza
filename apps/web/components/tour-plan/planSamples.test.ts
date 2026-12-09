import { describe, expect, it } from "vitest";
import { maxPlannable, setPlannedQuantity } from "./planSamples";

type Row = { doctorId: string; productId: string; quantity: number; productName?: string };
const none: Row[] = [];
const line = (productId: string, quantity: number): Row => ({ doctorId: "d1", productId, quantity });

describe("web tour plan sample planning", () => {
  it("lets the rep keep what this plan already holds on top of what is free", () => {
    // 5 free on the shelf, 3 already reserved by this plan for this doctor.
    expect(maxPlannable({ productId: "p1", available: 5 }, [line("p1", 3)], "d1")).toBe(8);
    expect(maxPlannable({ productId: "p1", available: 5 }, [], "d1")).toBe(5);
  });

  it("sets, replaces and removes a doctor's line, keeping other doctors", () => {
    const other: Row = { doctorId: "d2", productId: "p1", quantity: 2 };
    let rows = setPlannedQuantity([other], "d1", { productId: "p1", productName: "Amoxy" }, 4);
    expect(rows).toEqual([other, { doctorId: "d1", productId: "p1", productName: "Amoxy", quantity: 4 }]);
    rows = setPlannedQuantity(rows, "d1", { productId: "p1", productName: "Amoxy" }, 6);
    expect(rows.find((r) => r.doctorId === "d1")?.quantity).toBe(6);
    rows = setPlannedQuantity(rows, "d1", { productId: "p1", productName: "Amoxy" }, 0);
    expect(rows).toEqual([other]);
  });

  it("never stores a negative or fractional quantity", () => {
    expect(setPlannedQuantity(none, "d1", { productId: "p1" }, -3)).toEqual([]);
    expect(setPlannedQuantity(none, "d1", { productId: "p1" }, 2.7)[0]?.quantity).toBe(2);
  });
});
