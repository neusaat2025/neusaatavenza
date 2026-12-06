import { describe, expect, it } from "vitest";
import { draftFromLines, effectiveValue, lineProblem, linesToSave } from "./ProductTargetGrid";
import { targetImportSignature } from "@/lib/targetImport";
import type { TargetDetailLine } from "@/lib/api";

const line = (over: Partial<TargetDetailLine>): TargetDetailLine => ({
  productId: "p1", productName: "Cardiogard 10", ptr: 50, target: null, achieved: { units: 0, amount: 0 }, ...over,
});

describe("product target lines", () => {
  it("prices units at PTR when no value is typed, and a typed value wins", () => {
    expect(effectiveValue({ units: "10", value: "" }, 50)).toBe(500);
    expect(effectiveValue({ units: "10", value: "450" }, 50)).toBe(450);
    expect(effectiveValue({ units: "10", value: "" }, null)).toBeNull();
  });

  it("keeps a PTR-priced value blank, so changing units re-prices it", () => {
    expect(draftFromLines([
      line({ target: { units: 10, amount: 500, fromPtr: true } }),
      line({ productId: "p2", target: { units: null, amount: 1200, fromPtr: false } }),
      line({ productId: "p3" }),
    ])).toEqual({ p1: { units: "10", value: "" }, p2: { units: "", value: "1200" } });
  });

  it("sends only lines with something typed — a cleared line removes that target", () => {
    expect(linesToSave({ p1: { units: "10", value: "" }, p2: { units: "", value: "" }, p3: { units: "", value: "1,250" } })).toEqual([
      { productId: "p1", quantity: 10, amount: null },
      { productId: "p3", quantity: null, amount: 1250 },
    ]);
  });

  it("flags units with no PTR and no value before the save", () => {
    expect(lineProblem({ units: "10", value: "" }, null)).toBe("No PTR — enter a value");
    expect(lineProblem({ units: "10", value: "300" }, null)).toBeNull();
    expect(lineProblem({ units: "", value: "" }, null)).toBeNull();
  });

  it("matches the upload signatures the server stamps", () => {
    expect(targetImportSignature("territory_products")).toBe("MGAVENZA_TARGETS_TERRITORY_PRODUCTS_V1");
    expect(targetImportSignature("rep_total")).toBe("MGAVENZA_TARGETS_REP_TOTAL_V1");
  });
});
