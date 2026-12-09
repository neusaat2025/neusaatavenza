import { describe, expect, it } from "vitest";
import { assertPlanningFeatures } from "./tour-plan-features.js";

const actor = { tenantId: "t", sub: "rep", role: "mr" } as any;
const lookup = (grants: Record<string, string>) => async (_: unknown, module: string) => (grants[module] ?? "none") as any;
const sampleDay = { sampleSelections: [{ doctorId: "d", productId: "p", quantity: 1 }] };
const detailingDay = { detailingSelections: [{ targetType: "doctor", targetId: "d", assetId: "a" }] };

describe("tour plan planning follows the company plan", () => {
  it("refuses planned samples when samples is not in the plan (Core)", async () => {
    await expect(assertPlanningFeatures(actor, [sampleDay], lookup({}))).rejects.toMatchObject({ statusCode: 403 });
  });

  it("refuses planned e-detailing when detailing is not in the plan (Core)", async () => {
    await expect(assertPlanningFeatures(actor, [detailingDay], lookup({ samples: "write" }))).rejects.toMatchObject({ statusCode: 403 });
  });

  it("allows both on Pro and above", async () => {
    await expect(assertPlanningFeatures(actor, [sampleDay, detailingDay], lookup({ samples: "write", detailing: "read" }))).resolves.toBeUndefined();
  });

  it("does not look anything up when nothing is planned", async () => {
    const never = async () => { throw new Error("should not be called"); };
    await expect(assertPlanningFeatures(actor, [{ sampleSelections: [], detailingSelections: [] }, {}], never as any)).resolves.toBeUndefined();
  });
});
