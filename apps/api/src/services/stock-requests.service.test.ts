import { describe, expect, it } from "vitest";
import { actionSchema, draftSchema } from "./stock-requests.service.js";

const base = {
  purpose: "sample" as const,
  territoryId: "territory-1",
  requestedForUserId: "user-1",
  priority: "normal" as const,
  reason: "Product is required for upcoming field calls.",
  notes: "",
};

describe("stock request draft lines", () => {
  it("returns actionable validation messages for a missing or short reason", () => {
    const missing = draftSchema.safeParse({
      ...base,
      reason: "   ",
      lines: [{ productId: "product-1", quantity: 1 }],
    });
    const short = draftSchema.safeParse({
      ...base,
      reason: "Need",
      lines: [{ productId: "product-1", quantity: 1 }],
    });

    expect(missing.success).toBe(false);
    expect(short.success).toBe(false);
    if (!missing.success) expect(missing.error.flatten().fieldErrors.reason).toContain("Reason is required.");
    if (!short.success) expect(short.error.flatten().fieldErrors.reason).toContain("Reason must contain at least 5 characters.");
  });

  it("keeps existing catalogue product requests backward-compatible", () => {
    const parsed = draftSchema.parse({ ...base, lines: [{ productId: "product-1", quantity: 5 }] });
    expect(parsed.lines[0]).toMatchObject({ productId: "product-1", quantity: 5 });
  });

  it("accepts a non-catalogue product proposal", () => {
    const parsed = draftSchema.parse({
      ...base,
      lines: [{
        lineId: "proposal-123",
        quantity: 20,
        requestedProduct: { name: "New Sample 10 mg", category: "Tablets", mrp: 125, packSize: 10 },
      }],
    });
    expect(parsed.lines[0]?.requestedProduct).toMatchObject({
      name: "New Sample 10 mg", category: "Tablets", mrp: 125, packSize: 10,
      brand: "", strength: "", dosageForm: "",
    });
  });

  it("accepts a custom manufacturer without requiring request-time MRP", () => {
    const parsed = draftSchema.parse({
      ...base,
      neededBy: "2026-09-30",
      lines: [{
        lineId: "proposal-custom",
        quantity: 12,
        requestedProduct: {
          name: "New Veterinary Sample",
          category: "Injection",
          principalName: "Custom Animal Health Labs",
          packSize: 1,
        },
      }],
    });

    expect(parsed.neededBy).toBe("2026-09-30");
    expect(parsed.lines[0]?.requestedProduct).toMatchObject({
      principalName: "Custom Animal Health Labs",
    });
    expect(parsed.lines[0]?.requestedProduct?.mrp).toBeUndefined();
    expect(parsed.lines[0]?.requestedProduct?.principalId).toBeUndefined();
  });

  it("normalises a legacy needed-by timestamp without shifting its date", () => {
    const parsed = draftSchema.parse({
      ...base,
      neededBy: "2026-09-30T18:30:00.000Z",
      lines: [{ productId: "product-1", quantity: 1 }],
    });
    expect(parsed.neededBy).toBe("2026-09-30");
  });

  it("accepts audited setup details for a proposed Product Master record", () => {
    const parsed = actionSchema.parse({
      version: 1,
      mutationId: "mutation-product-setup",
      lineId: "proposal-custom",
      createProduct: true,
      productDetails: { mrp: 145.5, principalName: "Custom Animal Health Labs" },
    });
    expect(parsed.productDetails?.mrp).toBe(145.5);
  });

  it("accepts a calendar-only expected supply date without shifting it", () => {
    const parsed = actionSchema.parse({
      version: 1,
      mutationId: "mutation-expected-date",
      expectedAt: "2026-10-01",
    });
    expect(parsed.expectedAt).toBe("2026-10-01");
  });

  it("requires exactly one of catalogue product or proposed product", () => {
    expect(() => draftSchema.parse({ ...base, lines: [{ quantity: 1 }] })).toThrow();
    expect(() => draftSchema.parse({
      ...base,
      lines: [{ productId: "product-1", quantity: 1, requestedProduct: { name: "Duplicate", category: "Tablet", mrp: 1, packSize: 1 } }],
    })).toThrow();
  });
});
